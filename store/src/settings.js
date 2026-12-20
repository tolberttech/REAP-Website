import { now } from "./db.js";
import { UserError } from "./errors.js";

export const DEFAULT_SETTINGS = {
  business_name: "REAP – Restoration of Educational Advancement Programs",
  about:
    "REAP is a non-governmental, non-profit organization in Children Home, Bentol City, Montserrado County, Liberia, with a mission to provide needed tools, educational resources, psycho-social support and practical vocational training to restore hope and empowerment for children, orphans and young adults impacted by the civil wars. " +
    "Programs: REAP-VTCI (vocational training in General Agriculture, Tailoring, Auto Mechanics, Home Economics & Hospitality, General Construction, Early Childhood Development Education, and Christian Education & Counseling); " +
    "VAT-ECDC (Victoria A. Tolbert's Early Childhood Development Center, with a children's feeding program); PLI Seminars (leadership and ethics seminars with Pointman Leadership Institute); and FICM-USA / REAP-Liberia. " +
    "Donations: https://lifelinechild.org/how-to-donate/",
  whatsapp_number: "231778956979",
  contact_email: "",
  hours: "",
  delivery_info: "",
  categories: ["crops", "livestock", "fish", "other"],
  payment_methods: [
    { id: "mobile_money", label: "Mobile money", type: "manual", instructions: "", enabled: true },
    { id: "bank_transfer", label: "Bank transfer", type: "manual", instructions: "", enabled: true },
    { id: "cash", label: "Cash on delivery or at pick-up", type: "cash", instructions: "Pay in cash when your order is delivered or collected.", enabled: true },
  ],
  chat_enabled: true,
  grandpa_persona: "business",
  grandpa_language: "english",
  voice_enabled: false,
  voice_input: false,
  voice_name: "onyx",
  voice_accent: "light",
  bot_greeting: "Hi! I'm REAP's AI assistant. I can help with our farm products, orders and questions about REAP. How can I help?",
};

export const PERSONAS = ["general", "homework", "business", "farming", "culture"];
export const VOICES = ["onyx", "cedar", "ash", "ballad", "verse", "marin", "coral", "sage", "shimmer"];
export const ACCENTS = ["off", "light", "full"];
export const LANGUAGES = ["english", "liberian-english", "kpelle", "vai", "bassa"];
const LIMITS = { business_name: 120, about: 4000, whatsapp_number: 20, contact_email: 120, hours: 300, delivery_info: 600, bot_greeting: 300 };

export function getSettings(db) {
  const out = structuredClone(DEFAULT_SETTINGS);
  for (const row of db.prepare("SELECT key, value FROM settings").all()) {
    if (row.key in out) { try { out[row.key] = JSON.parse(row.value); } catch { /* keep default */ } }
  }
  return out;
}

export function validateSettings(patch) {
  const clean = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULT_SETTINGS)) throw new UserError(`Unknown setting: ${k}`);
    if (k in LIMITS) {
      if (typeof v !== "string" || v.length > LIMITS[k]) throw new UserError(`"${k}" must be text up to ${LIMITS[k]} characters.`);
      clean[k] = v.trim();
    } else if (k === "grandpa_persona") {
      if (!PERSONAS.includes(v)) throw new UserError(`Persona must be one of: ${PERSONAS.join(", ")}.`); clean[k] = v;
    } else if (k === "grandpa_language") {
      if (!LANGUAGES.includes(v)) throw new UserError(`Language must be one of: ${LANGUAGES.join(", ")}.`); clean[k] = v;
    } else if (k === "voice_name") {
      if (!VOICES.includes(v)) throw new UserError(`Voice must be one of: ${VOICES.join(", ")}.`); clean[k] = v;
    } else if (k === "voice_accent") {
      if (!ACCENTS.includes(v)) throw new UserError(`Accent must be one of: ${ACCENTS.join(", ")}.`); clean[k] = v;
    } else if (k === "chat_enabled" || k === "voice_enabled" || k === "voice_input") {
      clean[k] = !!v;
    } else if (k === "categories") {
      if (!Array.isArray(v) || v.length < 1 || v.length > 20) throw new UserError("Categories must be a list of 1 to 20 names.");
      clean[k] = [...new Set(v.map((c) => String(c).trim().toLowerCase()).filter((c) => /^[a-z0-9][a-z0-9 &-]{1,28}$/.test(c)))];
      if (!clean[k].length) throw new UserError("Category names must be 2 to 29 letters or numbers.");
    } else if (k === "payment_methods") {
      if (!Array.isArray(v) || v.length > 10) throw new UserError("Payment methods must be a list of up to 10.");
      const seen = new Set();
      clean[k] = v.map((m) => {
        const id = String(m.id || "").trim();
        if (!/^[a-z0-9_]{2,30}$/.test(id) || seen.has(id)) throw new UserError("Each payment method needs a unique id (letters, numbers, underscore).");
        seen.add(id);
        const label = String(m.label || "").trim().slice(0, 60);
        if (!label) throw new UserError("Each payment method needs a name.");
        return { id, label, type: m.type === "cash" ? "cash" : "manual", instructions: String(m.instructions || "").trim().slice(0, 800), enabled: !!m.enabled };
      });
    }
  }
  if ("whatsapp_number" in clean) {
    clean.whatsapp_number = clean.whatsapp_number.replace(/\D/g, "");
    if (clean.whatsapp_number && (clean.whatsapp_number.length < 8 || clean.whatsapp_number.length > 15)) throw new UserError("WhatsApp number must be 8 to 15 digits with the country code.");
  }
  if (clean.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.contact_email)) throw new UserError("That email address doesn't look right.");
  return clean;
}

export function saveSettings(db, patch) {
  const clean = validateSettings(patch);
  const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  for (const [k, v] of Object.entries(clean)) stmt.run(k, JSON.stringify(v));
  return { changed: Object.keys(clean), at: now() };
}

/** What anyone on the website may see. */
export function publicSettings(s, chatAvailable) {
  return {
    business_name: s.business_name, whatsapp_number: s.whatsapp_number, hours: s.hours, delivery_info: s.delivery_info,
    categories: s.categories, chat_enabled: !!(s.chat_enabled && chatAvailable), bot_greeting: s.bot_greeting,
    voice_enabled: !!(s.voice_enabled && s.chat_enabled && chatAvailable),
    voice_input: !!(s.voice_input && s.chat_enabled && chatAvailable),
    payment_methods: s.payment_methods.filter((m) => m.enabled).map((m) => ({ id: m.id, label: m.label })),
  };
}
