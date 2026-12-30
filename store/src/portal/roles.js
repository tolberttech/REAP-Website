/** Staff roles (plan section 12). What each role can do to each kind of record is written in collections.js. */
export const ROLES = {
  board: { label: "Board member", about: "Read-only strategic dashboards and approved reports." },
  ed: { label: "Executive Director", about: "Organization-wide oversight, approvals and authorized reports." },
  admin: { label: "Platform administrator", about: "User accounts, settings, website content and backups. No business data." },
  farm_manager: { label: "Farm manager", about: "Farm operations, production, tasks, livestock, fish and farm-related stock." },
  field: { label: "Field supervisor / worker", about: "Assigned tasks and short field forms only." },
  sales: { label: "Sales officer", about: "Products, customers, orders, deliveries and sales reports." },
  store: { label: "Storekeeper", about: "Stock receipts, issues, balances, purchasing and alerts." },
  finance: { label: "Finance officer", about: "Financial records, budgets, payments and financial reports." },
  programme: { label: "Programme officer", about: "Assigned projects, activities, participants and programme reports." },
  me: { label: "M&E officer", about: "Indicators, monitoring records and data quality for assigned projects." },
  hr: { label: "HR officer", about: "Staff profiles, attendance, training and leave." },
};
export const ROLE_IDS = Object.keys(ROLES);

/** The summary matrix shown to administrators (plan section 12.1). full = create and edit, part = own area, view = read only. */
export const MATRIX = [
  ["Dashboards and reports", { board: "view", ed: "view", farm_manager: "part", sales: "part", store: "part", finance: "part", programme: "part", me: "part", hr: "part" }],
  ["Farm operations", { ed: "view", farm_manager: "full", field: "part", store: "view" }],
  ["Inventory and procurement", { ed: "view", farm_manager: "part", sales: "view", store: "full", finance: "view" }],
  ["Sales and orders", { ed: "view", farm_manager: "view", sales: "full", store: "part", finance: "part" }],
  ["NGO programmes (summary)", { ed: "view", finance: "view", programme: "part", me: "part" }],
  ["Beneficiary personal details", { programme: "part", me: "part" }],
  ["Finance and budgets", { ed: "view", finance: "full" }],
  ["Staff and HR records", { ed: "view", hr: "full" }],
  ["Approvals", { ed: "full" }],
  ["Website content", { ed: "part", admin: "full", sales: "part", programme: "part" }],
  ["Users, roles and settings", { ed: "view", admin: "full" }],
];

/** Which dashboards a role sees. */
export const DASHBOARDS = {
  board: ["executive"], ed: ["executive", "farm", "inventory", "sales", "programmes", "finance", "adoption"], admin: ["adoption"],
  farm_manager: ["farm", "inventory"], field: [], sales: ["sales"], store: ["inventory"], finance: ["finance", "sales"], programme: ["programmes"], me: ["programmes"], hr: [],
};
/** Who may use the sales screens (orders, products, messages). read = look only; stage = move prepared orders along; pay = record payments. */
export const SALES = {
  ed: ["read"], farm_manager: ["read"], sales: ["read", "write", "stage", "pay", "products"], store: ["read", "stage"], finance: ["read", "pay", "refund"],
};
