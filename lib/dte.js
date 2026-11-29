/**
 * dte.js — Generación y firma de documentos tributarios electrónicos (DTE) para el SII de Chile
 *
 * Proceso:
 *   1. buildDteXml()    → XML del documento sin firma
 *   2. signDte()        → Firma RSA-SHA1 del DTE con cert del contribuyente + TED con clave CAF
 *   3. wrapEnvioDte()   → Sobre EnvioDTE firmado
 *   4. sendToSii()      → Upload al SII, devuelve trackId
 */

import forge from 'node-forge';
import { create } from 'xmlbuilder2';
import crypto from 'crypto';
import { SignedXml } from 'xml-crypto';
import https from 'https';

// ─── Constantes SII ──────────────────────────────────────────────────────────

const SII_URL_CERT = 'https://maullin.sii.cl/cgi_dte/UPL/DTEUpload';
const SII_URL_PROD = 'https://palena.sii.cl/cgi_dte/UPL/DTEUpload';

const TIPO_NOMBRES = {
  33: 'Factura Electrónica',
  34: 'Factura No Afecta o Exenta Electrónica',
  39: 'Boleta Electrónica',
  41: 'Boleta No Afecta o Exenta Electrónica',
  46: 'Factura de Compra Electrónica',
  52: 'Guía de Despacho Electrónica',
  56: 'Nota de Débito Electrónica',
  61: 'Nota de Crédito Electrónica',
  110: 'Factura de Exportación Electrónica',
  111: 'Nota de Débito de Exportación Electrónica',
  112: 'Nota de Crédito de Exportación Electrónica',
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function pad2(n) { return String(n).padStart(2, '0'); }

function formatDate(d) {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
}

// Normaliza RUT: quita puntos, conserva guión. "78.442.211-9" → "78442211-9"
function normRut(rut) {
  return (rut || '').replace(/\./g, '');
}

function sha1b64(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('base64');
}

function rsaSha1Sign(privateKeyPem, data) {
  const privateKey = forge.pki.privateKeyFromPem(privateKeyPem);
  const md = forge.md.sha1.create();
  md.update(data, 'utf8');
  return forge.util.encode64(privateKey.sign(md));
}

// Normaliza XML: quita espacios entre tags manteniendo valores de elementos
function c14nXml(xml) {
  return xml.replace(/>\s+</g, '><').trim();
}

// Extrae Modulus y Exponent RSA del certPem para incluir en KeyInfo
// El XSD del SII (xmldsignature_v10.xsd) requiere KeyValue > RSAKeyValue ANTES de X509Data
function getRsaKeyValueB64(certPem) {
  const cert = forge.pki.certificateFromPem(certPem);
  const pub  = cert.publicKey;
  // Modulus: BigInteger → bytes big-endian sin signo (agregar 0x00 si bit más alto está activo)
  const modHex  = pub.n.toString(16);
  const modPad  = modHex.length % 2 ? '0' + modHex : modHex;
  const modBuf  = Buffer.from(modPad, 'hex');
  const modBytes = (modBuf[0] & 0x80) ? Buffer.concat([Buffer.from([0x00]), modBuf]) : modBuf;
  const expHex  = pub.e.toString(16);
  const expPad  = expHex.length % 2 ? '0' + expHex : expHex;
  return {
    modulus:  modBytes.toString('base64'),
    exponent: Buffer.from(expPad, 'hex').toString('base64'),
  };
}

// ─── Cargar certificado PKCS#12 ──────────────────────────────────────────────

/**
 * Carga un certificado .p12/.pfx y devuelve { privateKeyPem, certPem, rut }
 * @param {Buffer|string} p12Buffer  — contenido del .p12 (Buffer o base64)
 * @param {string} password
 */
export function loadP12(p12Buffer, password) {
  const p12Der = typeof p12Buffer === 'string'
    ? forge.util.decode64(p12Buffer)
    : forge.util.createBuffer(p12Buffer).getBytes();

  const p12Asn1 = forge.asn1.fromDer(p12Der);
  const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, password);

  let privateKey = null;
  const certs = [];

  for (const safeContent of p12.safeContents) {
    for (const safeBag of safeContent.safeBags) {
      if (safeBag.type === forge.pki.oids.pkcs8ShroudedKeyBag ||
          safeBag.type === forge.pki.oids.keyBag) {
        privateKey = safeBag.key;
      }
      if (safeBag.type === forge.pki.oids.certBag) {
        certs.push(safeBag.cert);
      }
    }
  }

  if (!privateKey || certs.length === 0) throw new Error('P12 inválido: no se encontró clave o certificado');

  // Seleccionar certificado de hoja: preferir el que comparte clave privada
  let certificate = certs.find(c => {
    try { return c.publicKey.n.equals(privateKey.n); } catch { return false; }
  });
  // Si falla la comparación de claves, buscar el cert NO-CA (extremo de la cadena)
  if (!certificate) {
    certificate = certs.find(c => {
      try {
        const bc = c.getExtension('basicConstraints');
        return !bc || !bc.cA;
      } catch { return false; }
    });
  }
  // Último fallback: el último cert del bag (en Firma.Digital suele ser el end-entity)
  if (!certificate) certificate = certs[certs.length - 1];

  const privateKeyPem = forge.pki.privateKeyToPem(privateKey);
  const certPem = forge.pki.certificateToPem(certificate);

  // Extraer RUT del subject — node-forge llama 'serialName' al OID 2.5.4.5
  let rut = null;
  const rutRegex = /(\d{1,8}-[\dkK])/i;
  for (const field of ['CN', 'serialNumber', 'serialName', 'UID', 'title', 'uniqueIdentifier']) {
    const val = certificate.subject.getField(field)?.value || '';
    const m = val.match(rutRegex);
    if (m) { rut = m[1].toUpperCase(); break; }
  }
  if (!rut) {
    for (const attr of certificate.subject.attributes) {
      const m = (attr.value || '').toString().match(rutRegex);
      if (m) { rut = m[1].toUpperCase(); break; }
    }
  }
  // Intentar SubjectAlternativeName (CAs chilenas como Firma.Digital usan OtherName para RUT)
  if (!rut) {
    try {
      const sanExt = certificate.getExtension('subjectAltName');
      if (sanExt) {
        for (const altName of (sanExt.altNames || [])) {
          const m = (altName.value || '').toString().match(rutRegex);
          if (m) { rut = m[1].toUpperCase(); break; }
        }
      }
    } catch {}
  }
  console.log('[DTE] cert subject:', certificate.subject.attributes.map(a => `${a.name||a.type}=${a.value}`).join(', '));
  console.log('[DTE] rut extraído del cert:', rut);

  return { privateKeyPem, certPem, rut };
}

// ─── Extraer clave privada del CAF ───────────────────────────────────────────

/**
 * Parsea el XML del CAF y devuelve { cafXml, clavePrivadaPem, clavePublicaHex, tipoDoc, folioDesde, folioHasta }
 */
export function parseCaf(xmlCaf) {
  const rsask = xmlCaf.match(/<RSASK>([\s\S]*?)<\/RSASK>/)?.[1]?.trim();
  if (!rsask) throw new Error('CAF inválido: no se encontró <RSASK>');

  // El SII entrega el RSASK como PEM completo con headers BEGIN/END
  let clavePrivadaPem;
  if (rsask.includes('-----BEGIN')) {
    try {
      forge.pki.privateKeyFromPem(rsask); // validar
      clavePrivadaPem = rsask;
    } catch (e) {
      throw new Error('CAF inválido: clave privada no válida — ' + e.message);
    }
  } else {
    // Fallback: tratar como DER base64 sin headers
    const b64clean = rsask.replace(/\s+/g, '');
    const b64pad   = b64clean + '='.repeat((4 - b64clean.length % 4) % 4);
    const derBytes = forge.util.decode64(b64pad);
    try {
      const key = forge.pki.privateKeyFromAsn1(
        forge.asn1.fromDer(derBytes, { strict: false, parseAllBytes: false })
      );
      clavePrivadaPem = forge.pki.privateKeyToPem(key);
    } catch (e) {
      throw new Error('CAF inválido: no se pudo leer <RSASK> — ' + e.message);
    }
  }

  const tipoDoc    = parseInt(xmlCaf.match(/<TD>(\d+)<\/TD>/)?.[1]);
  const folioDesde = parseInt(xmlCaf.match(/<RNG>[\s\S]*?<D>(\d+)<\/D>/)?.[1]);
  const folioHasta = parseInt(xmlCaf.match(/<RNG>[\s\S]*?<H>(\d+)<\/H>/)?.[1]);

  return { cafXml: xmlCaf, clavePrivadaPem, tipoDoc, folioDesde, folioHasta };
}

// ─── Generar TED (Timbre Electrónico DTE) ────────────────────────────────────

/**
 * Genera el TED — bloque firmado con la clave del CAF que va al final del DTE
 * @param {object} params
 * @param {string} params.cafXml      — XML completo del CAF
 * @param {string} params.clavePrivadaPem — PEM de la clave privada del CAF (RSASK)
 * @param {number} params.tipoDoc
 * @param {string} params.rutEmisor   — RUT empresa: "78442211-9"
 * @param {number} params.folio
 * @param {string} params.fechaEmision — "YYYY-MM-DD"
 * @param {string} params.rutReceptor
 * @param {number} params.montoTotal
 * @param {string} params.timestampFirma — ISO datetime: "2024-01-15T10:30:00"
 */
function buildTed({ cafXml, clavePrivadaPem, tipoDoc, rutEmisor, folio, fechaEmision, rutReceptor, montoTotal, timestampFirma, it1 = 'Item', rsr = '' }) {
  const re  = normRut(rutEmisor);
  const rr  = normRut(rutReceptor);
  // IT1 y RSR: máx 40 chars, solo texto plano sin < >
  const it1Safe = String(it1 || 'Item').replace(/[<>&"']/g, '').slice(0, 40) || 'Item';
  const rsrSafe = String(rsr || '').replace(/[<>&"']/g, '').slice(0, 40);

  const cafBlock = xmlCaf_extractCafBlock(cafXml);
  const ddFinal = `<DD><RE>${re}</RE><TD>${tipoDoc}</TD><F>${folio}</F><FE>${fechaEmision}</FE><RR>${rr}</RR><RSR>${rsrSafe}</RSR><MNT>${montoTotal}</MNT><IT1>${it1Safe}</IT1>${cafBlock}<TSTED>${timestampFirma}</TSTED></DD>`;

  const signature = rsaSha1Sign(clavePrivadaPem, ddFinal);

  // Nota: el elemento externo del TED es FRMT (firma del emisor sobre DD),
  // distinto de FRMA que es la firma del SII dentro del bloque CAF.
  return `<TED version="1.0">${ddFinal}<FRMT algoritmo="SHA1withRSA">${signature}</FRMT></TED>`;
}

function xmlCaf_extractCafBlock(xmlCaf) {
  const match = xmlCaf.match(/(<CAF[\s\S]*?<\/CAF>)/);
  if (!match) return '';
  return match[1].replace(/>\s+</g, '><').trim();
}

// ─── Construir XML del DTE ───────────────────────────────────────────────────

/**
 * Construye el XML de un DTE (sin firma RSA del documento, sin TED)
 * Devuelve el string XML listo para firmar
 */
export function buildDteXml(doc, empresa) {
  const {
    tipo_documento, folio, fecha_emision, fecha_vencimiento,
    receptor_rut, receptor_nombre, receptor_giro, receptor_direccion,
    valor_unidad, medio_pago, sucursal,
    neto, iva, exento, total,
    items, referencias,
  } = doc;

  const esExento = tipo_documento === 41 || tipo_documento === 34;
  const esBoleta = tipo_documento === 39 || tipo_documento === 41;

  // Receptor: boletas a consumidor final usan RUT 66666666-6
  const rxRut = receptor_rut || '66666666-6';
  const rxNombre = receptor_nombre || (esBoleta ? 'Consumidor Final' : '');

  // Items detail — orden según DetalleType en DTE_v10.xsd:
  // NroLinDet → CdgItem* → IndExe? → NmbItem → QtyItem → PrcItem → DescuentoPct? → DescuentoMonto? → MontoItem
  const detalles = (items || []).map((it, i) => {
    const lines = [`<NroLinDet>${i + 1}</NroLinDet>`];
    if (it.codigo) lines.push(`<CdgItem><TpoCodigo>INT1</TpoCodigo><VlrCodigo>${it.codigo}</VlrCodigo></CdgItem>`);
    if (it.exento) lines.push(`<IndExe>1</IndExe>`);
    lines.push(`<NmbItem>${escXml(it.descripcion)}</NmbItem>`);
    lines.push(`<QtyItem>${it.cantidad}</QtyItem>`);
    lines.push(`<PrcItem>${it.precio_unitario}</PrcItem>`);
    if (it.descuento_pct) lines.push(`<DescuentoPct>${it.descuento_pct}</DescuentoPct>`);
    if (it.descuento_monto) lines.push(`<DescuentoMonto>${it.descuento_monto}</DescuentoMonto>`);
    lines.push(`<MontoItem>${it.total_linea}</MontoItem>`);
    return `<Detalle>${lines.join('')}</Detalle>`;
  }).join('');

  // Referencias (para NC/ND)
  const refs = (referencias || []).map((r, i) => {
    return `<Referencia><NroLinRef>${i + 1}</NroLinRef><TpoDocRef>${r.tipo_doc}</TpoDocRef><FolioRef>${r.folio}</FolioRef><FchRef>${r.fecha}</FchRef><CodRef>${r.codigo || 1}</CodRef><RazonRef>${escXml(r.motivo || '')}</RazonRef></Referencia>`;
  }).join('');

  // Totales — orden según DTE_v10.xsd: MntNeto → MntExe → TasaIVA → IVA → MntTotal
  const totalesXml = esExento
    ? `<MntExe>${total}</MntExe><MntTotal>${total}</MntTotal>`
    : `<MntNeto>${neto}</MntNeto>${exento ? `<MntExe>${exento}</MntExe>` : ''}<TasaIVA>19</TasaIVA><IVA>${iva}</IVA><MntTotal>${total}</MntTotal>`;

  // IdDoc — orden según IdDocType en DTE_v10.xsd:
  // TipoDTE(1) → Folio(2) → FchEmis(3) → MntBruto(9)? → FmaPago(12)? → FchVenc(27, último)
  const idDoc = [
    `<TipoDTE>${tipo_documento}</TipoDTE>`,
    `<Folio>${folio}</Folio>`,
    `<FchEmis>${formatDate(fecha_emision)}</FchEmis>`,
    (valor_unidad === 'bruto') ? `<MntBruto>1</MntBruto>` : '',
    medio_pago ? `<FmaPago>${medio_pago}</FmaPago>` : `<FmaPago>1</FmaPago>`,
    (!esBoleta && fecha_vencimiento) ? `<FchVenc>${formatDate(fecha_vencimiento)}</FchVenc>` : '',
  ].filter(Boolean).join('');

  const emisorXml = [
    `<RUTEmisor>${normRut(empresa.rut)}</RUTEmisor>`,
    `<RznSoc>${escXml(empresa.razon_social)}</RznSoc>`,
    `<GiroEmis>${escXml(empresa.giro)}</GiroEmis>`,
    empresa.telefono ? `<Telefono>${empresa.telefono}</Telefono>` : '',
    empresa.email ? `<CorreoEmisor>${empresa.email}</CorreoEmisor>` : '',
    empresa.acteco ? `<Acteco>${empresa.acteco}</Acteco>` : '',
    `<DirOrigen>${escXml(empresa.direccion)}</DirOrigen>`,
    `<CmnaOrigen>${escXml(empresa.comuna)}</CmnaOrigen>`,
    `<CiudadOrigen>${escXml(empresa.region)}</CiudadOrigen>`,
    sucursal && sucursal !== 'CASA MATRIZ' ? `<Sucursal>${escXml(sucursal)}</Sucursal>` : '',
  ].filter(Boolean).join('');

  const rxRutNorm = normRut(rxRut);
  const receptorXml = [
    `<RUTRecep>${rxRutNorm}</RUTRecep>`,
    `<RznSocRecep>${escXml(rxNombre)}</RznSocRecep>`,
    !esBoleta && receptor_giro ? `<GiroRecep>${escXml(receptor_giro)}</GiroRecep>` : '',
    !esBoleta && receptor_direccion ? `<DirRecep>${escXml(receptor_direccion)}</DirRecep>` : '',
  ].filter(Boolean).join('');

  const dteId = `F${folio}T${tipo_documento}`;

  return `<?xml version="1.0" encoding="UTF-8"?><DTE version="1.0" xmlns="http://www.sii.cl/SiiDte"><Documento ID="${dteId}"><Encabezado><IdDoc>${idDoc}</IdDoc><Emisor>${emisorXml}</Emisor><Receptor>${receptorXml}</Receptor><Totales>${totalesXml}</Totales></Encabezado>${detalles}${refs}</Documento></DTE>`;
}

function escXml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ─── Firmar DTE ──────────────────────────────────────────────────────────────

/**
 * Firma el DTE con el certificado del contribuyente y agrega el TED
 * @param {string} dteXml          — XML del DTE (sin firma)
 * @param {string} privateKeyPem   — clave privada del cert del contribuyente
 * @param {string} certPem         — certificado del contribuyente
 * @param {string} cafXml          — XML completo del CAF
 * @param {string} cafClavePrivPem — clave privada del CAF (RSASK)
 * @param {object} tedParams       — params para buildTed (sin cafXml/clavePrivadaPem)
 * @returns {string} XML DTE firmado con TED
 */
export function signDte(dteXml, privateKeyPem, certPem, cafXml, cafClavePrivPem, tedParams) {
  const now = new Date();
  const ts = `${formatDate(now)}T${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;

  // Extraer IT1 (primer ítem) y RSR (nombre receptor) desde el XML para el TED
  const it1 = dteXml.match(/<NmbItem>([^<]+)<\/NmbItem>/)?.[1] || 'Item';
  const rsr = dteXml.match(/<RznSocRecep>([^<]+)<\/RznSocRecep>/)?.[1] || '';

  const ted = buildTed({
    cafXml,
    clavePrivadaPem: cafClavePrivPem,
    timestampFirma: ts,
    it1,
    rsr,
    ...tedParams,
  });

  // Insertar TED + TmstFirma antes del cierre </Documento>
  // TmstFirma es obligatorio en DTE_v10.xsd (último elemento dentro de Documento)
  const dteConTed = dteXml.replace('</Documento>', `${ted}<TmstFirma>${ts}</TmstFirma></Documento>`);

  // Extraer el contenido de <Documento ID="...">...</Documento> para calcular digest
  const docContent = dteConTed.match(/(<Documento[\s\S]*?<\/Documento>)/)?.[1];
  if (!docContent) throw new Error('No se encontró bloque <Documento>');

  const docId = dteConTed.match(/ID="([^"]+)"/)?.[1];
  const digest = sha1b64(docContent);

  const signedInfo = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/><SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"/><Reference URI="#${docId}"><Transforms><Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/></Transforms><DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;

  const signatureValue = rsaSha1Sign(privateKeyPem, signedInfo);

  const certB64 = certPem.replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----/g, '').replace(/\s+/g, '');
  const { modulus, exponent } = getRsaKeyValueB64(certPem);

  // KeyInfo: KeyValue (RSAKeyValue) + X509Data — orden requerido por xmldsignature_v10.xsd del SII
  const keyInfo = `<KeyInfo><KeyValue><RSAKeyValue><Modulus>${modulus}</Modulus><Exponent>${exponent}</Exponent></RSAKeyValue></KeyValue><X509Data><X509Certificate>${certB64}</X509Certificate></X509Data></KeyInfo>`;
  const signatureBlock = `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">${signedInfo}<SignatureValue>${signatureValue}</SignatureValue>${keyInfo}</Signature>`;

  return dteConTed.replace('</DTE>', `${signatureBlock}</DTE>`);
}

// ─── Envolver en EnvioDTE y firmar el sobre ───────────────────────────────────

/**
 * Crea el sobre EnvioDTE con la firma del contribuyente
 */
export function wrapEnvioDte(dteFirmadoXml, empresa, { privateKeyPem, certPem, rutFirmante }) {
  const now = new Date();
  const ts = `${formatDate(now)}T${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;

  // Extraer tipo de documento para SubTotDTE (obligatorio en schema EnvioDTE_v10.xsd)
  const tipoDte = dteFirmadoXml.match(/<TipoDTE>(\d+)<\/TipoDTE>/)?.[1] || '33';

  // Solo quitar la declaración <?xml?> — mantener xmlns explícito en <DTE>
  // El SII requiere el namespace explícito para validar correctamente contra DTE_v10.xsd
  const dteEmbedido = dteFirmadoXml
    .replace(/^<\?xml[^?]*\?>\s*/, '');

  const caratula = `<Caratula version="1.0"><RutEmisor>${normRut(empresa.rut)}</RutEmisor><RutEnvia>${normRut(rutFirmante)}</RutEnvia><RutReceptor>60803000-K</RutReceptor><FchResol>${formatDate(empresa.fecha_resolucion)}</FchResol><NroResol>${empresa.numero_resolucion}</NroResol><TmstFirmaEnv>${ts}</TmstFirmaEnv><SubTotDTE><TpoDTE>${tipoDte}</TpoDTE><NroDTE>1</NroDTE></SubTotDTE></Caratula>`;

  const setDteId = `SetDoc`;
  const setDteContent = `<SetDTE ID="${setDteId}">${caratula}${dteEmbedido}</SetDTE>`;

  const digest = sha1b64(setDteContent);

  const signedInfo = `<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#"><CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/><SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"/><Reference URI="#${setDteId}"><Transforms><Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/></Transforms><DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;

  const signatureValue = rsaSha1Sign(privateKeyPem, signedInfo);
  const certB64 = certPem.replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----/g, '').replace(/\s+/g, '');
  const { modulus: mod2, exponent: exp2 } = getRsaKeyValueB64(certPem);

  // KeyInfo: KeyValue (RSAKeyValue) + X509Data — orden requerido por xmldsignature_v10.xsd del SII
  const keyInfo2 = `<KeyInfo><KeyValue><RSAKeyValue><Modulus>${mod2}</Modulus><Exponent>${exp2}</Exponent></RSAKeyValue></KeyValue><X509Data><X509Certificate>${certB64}</X509Certificate></X509Data></KeyInfo>`;
  const firma = `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">${signedInfo}<SignatureValue>${signatureValue}</SignatureValue>${keyInfo2}</Signature>`;

  const envioDte = `<?xml version="1.0" encoding="ISO-8859-1"?>\n<EnvioDTE version="1.0" xmlns="http://www.sii.cl/SiiDte" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.sii.cl/SiiDte EnvioDTE_v10.xsd">${setDteContent}${firma}</EnvioDTE>`;
  // Log en chunks para evitar truncación de Vercel (límite ~16KB por línea)
  const chunkSize = 1800;
  for (let i = 0; i < envioDte.length; i += chunkSize) {
    console.log(`[DTE] XML[${i}:${Math.min(i+chunkSize, envioDte.length)}]:`, envioDte.slice(i, i + chunkSize));
  }
  return envioDte;
}

// ─── Enviar al SII ────────────────────────────────────────────────────────────

function siiDecodeEntities(s) {
  // Decodificar una o dos veces (el SII a veces doble-codifica las entidades)
  let r = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");
  if (r.includes('&lt;')) {
    r = r.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  }
  return r;
}

// Extrae el texto de un elemento XML ignorando namespace (ej. <SII:ESTADO> o <ESTADO>)
function siiGet(xml, tag) {
  return xml.match(new RegExp(`${tag}>([^<]+)<`))?.[1]?.trim();
}

/**
 * Obtiene el token de autenticación del SII usando xml-crypto para firma XMLDSig correcta
 */
async function getSiiToken(rutFirmante, privateKeyPem, certPem, ambiente) {
  const baseUrl = ambiente === 'produccion'
    ? 'https://palena.sii.cl'
    : 'https://maullin.sii.cl';

  const soapHdr = { 'Content-Type': 'text/xml; charset=UTF-8', 'SOAPAction': '""' };

  // Paso 1: semilla
  const semillaRes = await fetch(`${baseUrl}/DTEWS/CrSeed.jws`, {
    method: 'POST',
    headers: soapHdr,
    body: `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><m:getSeed xmlns:m="SiiDte" soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"/></soapenv:Body></soapenv:Envelope>`,
  });
  const semillaXml = siiDecodeEntities(await semillaRes.text());
  const semilla = siiGet(semillaXml, 'SEMILLA');
  if (!semilla) throw new Error(`SII: no se obtuvo semilla. Respuesta: ${semillaXml.slice(0, 500)}`);

  // Paso 2: firmar semilla con xml-crypto (XMLDSig correcto con canonicalización real)
  const certB64 = certPem
    .replace(/-----BEGIN CERTIFICATE-----/, '')
    .replace(/-----END CERTIFICATE-----/, '')
    .replace(/[\r\n\s]/g, '');

  const xmlBase = `<getToken><item><Semilla>${semilla}</Semilla></item></getToken>`;

  const sig = new SignedXml({
    // C14N inclusivo (igual que la implementación Java oficial del SII)
    canonicalizationAlgorithm: 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    signatureAlgorithm: 'http://www.w3.org/2000/09/xmldsig#rsa-sha1',
    privateKey: privateKeyPem,
  });

  sig.addReference({
    xpath: "/*[local-name()='getToken']",
    digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1',
    // enveloped-signature excluye el <Signature> antes de calcular el digest — imprescindible
    transforms: [
      'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
      'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
    ],
    isEmptyUri: true,
  });

  // X509Certificate en X509Data — estructura estándar, confirmada en implementación Java del SII
  sig.getKeyInfoContent = () => `<X509Data><X509Certificate>${certB64}</X509Certificate></X509Data>`;

  sig.computeSignature(xmlBase, {
    location: { reference: "/*[local-name()='getToken']", action: 'append' },
  });

  const semillaFirmada = sig.getSignedXml();
  console.log('[DTE] semillaFirmada:', semillaFirmada.slice(0, 1200));

  // Paso 3: enviar al SII con entidades HTML (no CDATA — Apache Axis más compatible)
  const semillaEscapada = semillaFirmada
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const tokenRes = await fetch(`${baseUrl}/DTEWS/GetTokenFromSeed.jws`, {
    method: 'POST',
    headers: soapHdr,
    body: `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><m:getToken xmlns:m="SiiDte" soapenv:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><pszXml xsi:type="xsd:string">${semillaEscapada}</pszXml></m:getToken></soapenv:Body></soapenv:Envelope>`,
  });
  const tokenXml = siiDecodeEntities(await tokenRes.text());
  console.log('[DTE] tokenXml:', tokenXml.slice(0, 600));
  const token = siiGet(tokenXml, 'TOKEN');
  if (!token) {
    const estado = siiGet(tokenXml, 'ESTADO') || '?';
    const glosa  = siiGet(tokenXml, 'GLOSA')  || '';
    throw new Error(`SII: token rechazado. Estado ${estado}: ${glosa || tokenXml.slice(0, 400)}`);
  }

  return token;
}

/**
 * Envía el EnvioDTE al SII y devuelve el trackId
 */
export async function sendToSii(envioDteXml, empresa, rutFirmante, privateKeyPem, certPem) {
  const ambiente = empresa.ambiente || 'certificacion';
  const uploadUrl = ambiente === 'produccion' ? SII_URL_PROD : SII_URL_CERT;

  const token = await getSiiToken(rutFirmante, privateKeyPem, certPem, ambiente);
  console.log('[DTE] token obtenido:', token?.slice(0, 20) + '...');

  // RUTs sin puntos ni guión para los campos del form
  const rutEmpClean  = normRut(empresa.rut).replace('-', '');
  const rutNum       = rutEmpClean.slice(0, -1);
  const dv           = rutEmpClean.slice(-1);
  const rutSendClean = normRut(rutFirmante).replace('-', '');
  const rutSendNum   = rutSendClean.slice(0, -1);
  const dvSend       = rutSendClean.slice(-1);
  console.log('[DTE] upload params — rutSender:', rutSendNum, dvSend, 'rutCompany:', rutNum, dv);

  // Multipart manual con Content-Length explícito — el CGI legacy del SII no soporta chunked encoding
  const boundary = `SiiBoundary${Date.now().toString(16)}`;
  const CRLF = '\r\n';
  const xmlBuf = Buffer.from(envioDteXml, 'latin1');
  const bodyParts = [
    Buffer.from(`--${boundary}${CRLF}Content-Disposition: form-data; name="rutSender"${CRLF}${CRLF}${rutSendNum}${CRLF}`),
    Buffer.from(`--${boundary}${CRLF}Content-Disposition: form-data; name="dvSender"${CRLF}${CRLF}${dvSend}${CRLF}`),
    Buffer.from(`--${boundary}${CRLF}Content-Disposition: form-data; name="rutCompany"${CRLF}${CRLF}${rutNum}${CRLF}`),
    Buffer.from(`--${boundary}${CRLF}Content-Disposition: form-data; name="dvCompany"${CRLF}${CRLF}${dv}${CRLF}`),
    Buffer.from(`--${boundary}${CRLF}Content-Disposition: form-data; name="archivo"; filename="EnvioDTE.xml"${CRLF}Content-Type: text/xml${CRLF}${CRLF}`),
    xmlBuf,
    Buffer.from(`${CRLF}--${boundary}--${CRLF}`),
  ];
  const body = Buffer.concat(bodyParts);

  const urlObj = new URL(uploadUrl);
  const { status: httpStatus, body: uploadRaw } = await new Promise((resolve, reject) => {
    const req = https.request({
      hostname: urlObj.hostname,
      path: urlObj.pathname,
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
        'Cookie': `TOKEN=${token}`,
        'User-Agent': 'Mozilla/4.0 (compatible; PROG 1.0; Linux)',
      },
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });

  const uploadText = siiDecodeEntities(uploadRaw);
  console.log('[DTE] uploadResponse HTTP', httpStatus, uploadText.slice(0, 2000));

  // La respuesta RECEPCIONDTE usa <STATUS> (no <ESTADO>)
  // Buscar también TRACKID/STATUS en texto plano como fallback
  let trackId = siiGet(uploadText, 'TRACKID');
  let status  = siiGet(uploadText, 'STATUS') || siiGet(uploadText, 'ESTADO');
  if (!status) {
    status = uploadText.match(/(?:STATUS|ESTADO)[=:\s>]+(\d+)/i)?.[1];
  }
  if (!trackId) {
    trackId = uploadText.match(/TRACKID[=:\s>]+(\d+)/i)?.[1];
  }

  // STATUS 0 = recibido OK y en proceso (tendrá TRACKID)
  if (status !== '0' || !trackId) {
    throw new Error(`SII rechazó envío. STATUS: ${status ?? 'undefined'}. Respuesta: ${uploadText.slice(0, 800)}`);
  }

  return { trackId, respuestaSii: uploadText };
}

// ─── Consultar estado en SII ─────────────────────────────────────────────────

export async function consultarEstadoSii(trackId, empresa, rutFirmante, privateKeyPem) {
  const ambiente = empresa.ambiente || 'certificacion';
  const baseUrl = ambiente === 'produccion' ? 'https://palena.sii.cl' : 'https://maullin.sii.cl';

  const token = await getSiiToken(rutFirmante, privateKeyPem, ambiente);

  const rutNum = empresa.rut.replace('-', '').slice(0, -1);
  const url = `${baseUrl}/cgi_dte/UPL/DTEUpload?rutEmisor=${rutNum}&trackId=${trackId}`;

  const r = await fetch(url, {
    headers: { Cookie: `TOKEN=${token}` },
  });
  const text = await r.text();

  const estado = text.match(/<ESTADO>([^<]+)<\/ESTADO>/)?.[1];
  const glosa = text.match(/<GLOSA>([^<]+)<\/GLOSA>/)?.[1];

  return { estado, glosa, raw: text };
}
