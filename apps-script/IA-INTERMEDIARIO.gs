/**********************************************************************
 * NUMMEROS by CONTAX — INTERMEDIARIO DE IA del Sistema Contable
 * --------------------------------------------------------------------
 * Guarda escondidas las API keys de DeepSeek y Gemini. El sistema
 * (sistema.contaxbolivia.com) le manda la pregunta a este script, el
 * script revisa que el usuario esté autorizado (correo + PIN del sistema)
 * y recién ahí llama a la IA. Las keys NUNCA llegan al navegador.
 *
 *  - Texto (chat, reportes): DeepSeek. Si no hay key de DeepSeek, Gemini.
 *  - Imágenes y PDF: Gemini.
 *
 * ESTE ARCHIVO NO TIENE NINGUNA KEY (el repositorio es público).
 * Las keys se ponen en: Configuración del proyecto → Propiedades del script
 *     DEEPSEEK_KEY = (tu key de DeepSeek)
 *     GEMINI_KEY   = (tu key de Gemini)
 *
 * PUBLICARLO (con la cuenta info@contaxbolivia.com):
 *   1. https://script.google.com → Nuevo proyecto → nómbralo "IA NUMMEROS CONTABLE".
 *   2. Borra lo que trae y pega TODO este archivo. Guarda.
 *   3. Configuración del proyecto (engranaje) → Propiedades del script →
 *      agrega DEEPSEEK_KEY y GEMINI_KEY.
 *   4. Implementar → Nueva implementación → Aplicación web
 *        Ejecutar como: Yo    ·    Quién tiene acceso: Cualquier usuario
 *   5. Autoriza y copia la URL que termina en /exec.
 *   6. Sistema → NUMMEROS IA → "Intermediario de IA" → pega la URL → Probar y guardar.
 *
 *   Al cambiar el código: Implementar → Gestionar implementaciones →
 *   editar → Versión: Nueva versión (así la URL no cambia).
 **********************************************************************/

var IA_VERSION = 1;
var FIREBASE_API_KEY = "AIzaSyC20z4ToZtFSAlfOiUOJeC4BAUSEpYyk4Q"; // configuración web de Firebase: pública por diseño
var FIREBASE_PROYECTO = "sistema-contable-contax";
var MODELO_DEEPSEEK = "deepseek-chat";
var MODELO_GEMINI = "gemini-flash-latest"; // Google lo apunta siempre a su Flash más nuevo
var LIMITE_DIARIO_USUARIO = 200;  // consultas por usuario por día
var LIMITE_DIARIO_TOTAL = 1500;   // consultas de todo el equipo por día

function doGet() {
  return json_({ ok: true, servicio: "IA NUMMEROS CONTABLE", version: IA_VERSION });
}

function doPost(e) {
  var out;
  try {
    var d = JSON.parse(e.postData.contents);
    var u = verificarUsuario_(d.email, d.pin);
    if (d.accion === "probar") {
      var p = PropertiesService.getScriptProperties();
      out = { ok: true, version: IA_VERSION, deepseek: !!p.getProperty("DEEPSEEK_KEY"), gemini: !!p.getProperty("GEMINI_KEY"), usuario: u.nombre || u.email };
    } else if (d.accion === "ia") {
      contarConsulta_(u.email);
      out = { ok: true, texto: responder_(d) };
    } else {
      out = { ok: false, error: "accion_desconocida" };
    }
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return json_(out);
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// ── Usuarios autorizados: los mismos del sistema (contax_config/acceso) ──
function verificarUsuario_(email, pin) {
  email = String(email || "").trim().toLowerCase();
  pin = String(pin || "");
  if (!email) throw new Error("sin_sesion");
  if (!pin) throw new Error("sin_pin");
  var lista = usuariosAutorizados_();
  var u = null;
  for (var i = 0; i < lista.length; i++) {
    if (String(lista[i].email || "").trim().toLowerCase() === email) { u = lista[i]; break; }
  }
  if (!u || u.habilitado === false) throw new Error("no_autorizado");
  if (!u.pin || String(u.pin) !== pin) throw new Error("pin_incorrecto");
  return u;
}

function usuariosAutorizados_() {
  var cache = CacheService.getScriptCache();
  var c = cache.get("authusers");
  if (c) return JSON.parse(c);
  var tok = JSON.parse(UrlFetchApp.fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + FIREBASE_API_KEY, {
    method: "post", contentType: "application/json", payload: JSON.stringify({ returnSecureToken: true })
  }).getContentText()).idToken;
  var base = "https://firestore.googleapis.com/v1/projects/" + FIREBASE_PROYECTO + "/databases/(default)/documents/contax_config/";
  var lista = [];
  ["acceso", "global"].some(function (doc) {
    var r = UrlFetchApp.fetch(base + doc, { headers: { Authorization: "Bearer " + tok }, muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) return false;
    var f = JSON.parse(r.getContentText()).fields || {};
    var txt = "";
    if (doc === "acceso") txt = f.authusers && f.authusers.stringValue || "";
    else { try { txt = JSON.parse(f.data && f.data.stringValue || "{}").authusers || ""; } catch (e) {} }
    try { lista = JSON.parse(txt || "[]"); } catch (e) { lista = []; }
    return lista.length > 0;
  });
  if (!lista.length) throw new Error("sin_lista_usuarios");
  cache.put("authusers", JSON.stringify(lista), 300); // 5 minutos
  return lista;
}

// ── Límite diario (para que nadie gaste de más) ──
function contarConsulta_(email) {
  var hoy = Utilities.formatDate(new Date(), "America/La_Paz", "yyyyMMdd");
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var p = PropertiesService.getScriptProperties();
    var kU = "cnt_" + hoy + "_" + email, kT = "cnt_" + hoy + "_TOTAL";
    var nU = Number(p.getProperty(kU) || 0), nT = Number(p.getProperty(kT) || 0);
    if (nU >= LIMITE_DIARIO_USUARIO) throw new Error("limite_usuario");
    if (nT >= LIMITE_DIARIO_TOTAL) throw new Error("limite_total");
    p.setProperty(kU, String(nU + 1));
    p.setProperty(kT, String(nT + 1));
    if (nT === 0) limpiarContadores_(p, hoy);
  } finally { lock.releaseLock(); }
}
function limpiarContadores_(p, hoy) {
  var todas = p.getKeys();
  for (var i = 0; i < todas.length; i++) {
    var k = todas[i];
    if (k.indexOf("cnt_") === 0 && k.indexOf("cnt_" + hoy) !== 0) p.deleteProperty(k);
  }
}

// ── Llamada a la IA ──
// d = { system, messages:[{role:'user'|'assistant', content}], archivo:{mime,data} (opcional), maxTokens }
function responder_(d) {
  var p = PropertiesService.getScriptProperties();
  var dsKey = p.getProperty("DEEPSEEK_KEY"), gmKey = p.getProperty("GEMINI_KEY");
  var msgs = (d.messages || []).filter(function (m) { return m && m.content; }).map(function (m) {
    return { role: m.role === "assistant" ? "assistant" : "user", content: String(m.content) };
  });
  if (!msgs.length) throw new Error("sin_mensaje");
  var system = String(d.system || "");
  var maxTok = Math.min(Number(d.maxTokens) || 1500, 4000);

  if (d.archivo && d.archivo.data) {
    if (!gmKey) throw new Error("falta_gemini");
    return gemini_(gmKey, system, msgs, d.archivo, maxTok);
  }
  if (dsKey) return deepseek_(dsKey, system, msgs, maxTok);
  if (gmKey) return gemini_(gmKey, system, msgs, null, maxTok);
  throw new Error("faltan_keys");
}

function deepseek_(key, system, msgs, maxTok) {
  var body = { model: MODELO_DEEPSEEK, max_tokens: maxTok, messages: (system ? [{ role: "system", content: system }] : []).concat(msgs) };
  var r = UrlFetchApp.fetch("https://api.deepseek.com/v1/chat/completions", {
    method: "post", contentType: "application/json", headers: { Authorization: "Bearer " + key },
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var j = JSON.parse(r.getContentText() || "{}");
  if (j.error) throw new Error("DeepSeek: " + (j.error.message || JSON.stringify(j.error)));
  return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
}

function gemini_(key, system, msgs, archivo, maxTok) {
  var contents = msgs.map(function (m) { return { role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }; });
  if (archivo) {
    var ult = contents[contents.length - 1];
    ult.parts.push({ inlineData: { mimeType: String(archivo.mime || "image/png"), data: String(archivo.data) } });
  }
  var body = { contents: contents }; // sin tope de salida: los modelos nuevos "piensan" y un tope bajo corta la respuesta
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  var r = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/models/" + MODELO_GEMINI + ":generateContent", {
    method: "post", contentType: "application/json", headers: { "x-goog-api-key": key },
    payload: JSON.stringify(body), muteHttpExceptions: true
  });
  var j = JSON.parse(r.getContentText() || "{}");
  if (j.error) throw new Error("Gemini: " + (j.error.message || JSON.stringify(j.error)));
  var parts = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [];
  return parts.map(function (x) { return x.text || ""; }).join("");
}
