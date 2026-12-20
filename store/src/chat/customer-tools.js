import { listPublic } from "../products.js";
import { getSettings } from "../settings.js";
import * as orders from "../orders.js";
import { createEnquiry } from "../enquiries.js";
import { UserError } from "../errors.js";

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description) => ({ type: "string", description });

export const customerTools = [
  { name: "search_products", description: "Search REAP's farm products that customers can see. Use before stating any price or availability. Leave query empty to list everything.",
    input_schema: obj({ query: str("Words to look for in the product name or description, e.g. 'cabbage'"), category: str("Optional category, e.g. crops, livestock, fish") }) },
  { name: "get_business_info", description: "REAP's contact details, hours, delivery information and payment methods.", input_schema: obj({}) },
  { name: "create_order", description: "Place an order request. Only call after the customer has clearly confirmed the order read back to them. Prices are set by the server. REAP still has to confirm the order before payment.",
    input_schema: obj({
      customer_name: str("Customer's full name"), phone: str("Phone or WhatsApp number"),
      delivery_method: { type: "string", enum: ["delivery", "pickup"] }, address: str("Delivery address or landmark (required for delivery)"),
      needed_when: str("When they need it, in their words"), notes: str("Special requests"),
      items: { type: "array", minItems: 1, maxItems: 30, items: obj({ product_id: { type: "integer", description: "Product id from search_products" }, quantity: { type: "integer", minimum: 1, maximum: 999 } }, ["product_id", "quantity"]) },
    }, ["customer_name", "phone", "delivery_method", "items"]) },
  { name: "get_order_status", description: "Check an order. Needs the order reference (like OR-2026-0001) and the phone number used on the order.",
    input_schema: obj({ order_ref: str("Order reference"), phone: str("Phone number used on the order") }, ["order_ref", "phone"]) },
  { name: "get_payment_options", description: "Amount due and how to pay for an order. Only available after REAP has confirmed the order. Needs order reference and phone.",
    input_schema: obj({ order_ref: str("Order reference"), phone: str("Phone number used on the order") }, ["order_ref", "phone"]) },
  { name: "choose_payment_method", description: "Record which payment method the customer will use (method_id from get_payment_options).",
    input_schema: obj({ order_ref: str("Order reference"), phone: str("Phone number used on the order"), method_id: str("Payment method id") }, ["order_ref", "phone", "method_id"]) },
  { name: "submit_payment_reference", description: "Record the transaction reference a customer sends after paying outside the chat. This does NOT confirm the payment: REAP staff check it.",
    input_schema: obj({ order_ref: str("Order reference"), phone: str("Phone number used on the order"), method_id: str("Payment method id"), transaction_reference: str("The payment or transaction reference/ID"), amount_paid: { type: "number", description: "Amount the customer says they paid" } }, ["order_ref", "phone", "method_id", "transaction_reference"]) },
  { name: "request_staff_followup", description: "Pass a question, complaint or special request to the REAP team, who will contact the customer.",
    input_schema: obj({ name: str("Customer's name"), phone: str("Phone or WhatsApp number"), topic: str("Short topic"), message: str("What the customer needs") }, ["name", "phone", "message"]) },
];

function guard(ctx, fn) {
  // Wrong reference/phone guesses count against the visitor so order details can't be brute-forced.
  if (ctx.limiter.count(`lookup:${ctx.ipKey}`, 3600_000) >= 8) throw new UserError("Too many unsuccessful lookups. Please wait a while or contact REAP on WhatsApp.", 429, "rate_limited");
  try { return fn(); }
  catch (e) { if (e instanceof UserError && e.status === 404) ctx.limiter.record(`lookup:${ctx.ipKey}`); throw e; }
}

export async function runCustomerTool(name, input, ctx) {
  const { db } = ctx;
  switch (name) {
    case "search_products": {
      const q = String(input.query || "").toLowerCase().trim(), cat = String(input.category || "").toLowerCase().trim();
      const list = listPublic(db).filter((p) => (!q || `${p.name} ${p.description} ${p.category}`.toLowerCase().includes(q)) && (!cat || p.category === cat)).slice(0, 20);
      return { count: list.length, note: "A price of null means the price is confirmed by REAP when it confirms the order.", products: list.map((p) => ({ id: p.id, name: p.name, category: p.category, unit: p.unit, price: p.price, currency: p.currency, availability: p.availability, description: p.description })) };
    }
    case "get_business_info": {
      const s = getSettings(db);
      return { name: s.business_name, whatsapp: s.whatsapp_number ? `+${s.whatsapp_number}` : null, hours: s.hours || null, delivery_info: s.delivery_info || null, payment_methods: s.payment_methods.filter((m) => m.enabled).map((m) => m.label) };
    }
    case "create_order": {
      if (!ctx.limiter.take(`order:${ctx.ipKey}`, ctx.orderLimit || 20, 3600_000)) throw new UserError("Too many orders from this connection. Please contact REAP on WhatsApp.", 429, "rate_limited");
      const o = orders.createOrder(db, input, { source: "chatbot", conversationId: ctx.conversationId, actor: "customer (chat)" });
      return { ref: o.ref, status: o.status, items: o.items, totals: o.totals, needs_quote: o.needs_quote, next_step: "REAP will confirm availability, price and delivery, then payment details can be shared." };
    }
    case "get_order_status": {
      const o = guard(ctx, () => orders.getOrderForCustomer(db, input.order_ref, input.phone));
      return orders.customerView(o);
    }
    case "get_payment_options": {
      guard(ctx, () => orders.getOrderForCustomer(db, input.order_ref, input.phone));
      return orders.paymentOptions(db, input.order_ref);
    }
    case "choose_payment_method": {
      guard(ctx, () => orders.getOrderForCustomer(db, input.order_ref, input.phone));
      const o = orders.choosePaymentMethod(db, input.order_ref, input.method_id, { actor: "customer (chat)" });
      return { ref: o.ref, payment_status: o.payment_status, payment_method: o.payment_method };
    }
    case "submit_payment_reference": {
      guard(ctx, () => orders.getOrderForCustomer(db, input.order_ref, input.phone));
      const o = orders.submitPaymentReference(db, input.order_ref, { method_id: input.method_id, reference: input.transaction_reference, amount: input.amount_paid }, { actor: "customer (chat)" });
      return { ref: o.ref, payment_status: o.payment_status, message: "Recorded. REAP's team will check this payment. It is NOT confirmed yet." };
    }
    case "request_staff_followup": {
      if (!ctx.limiter.take(`enq:${ctx.ipKey}`, 5, 3600_000)) throw new UserError("Too many messages sent. Please try again later or use WhatsApp.", 429, "rate_limited");
      createEnquiry(db, { name: input.name, phone: input.phone, topic: input.topic, message: input.message }, { source: "chatbot", conversationId: ctx.conversationId });
      return { sent: true, message: "The REAP team has your message and will contact the customer." };
    }
    default: throw new UserError(`Unknown tool: ${name}`);
  }
}
