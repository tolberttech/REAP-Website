import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProduct } from "./products.js";
import { saveImage } from "./images.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The five products the website already shows, so the store starts with what visitors see today. */
const SEED = [
  { name: "Cabbage", category: "crops", unit: "head", file: "cabbage.jpg", description: "Cabbage grown at the REAP farm in Bentol City." },
  { name: "Banana & plantain", category: "crops", unit: "bunch", file: "banana-plantain.jpg", description: "Banana and plantain from the REAP farm." },
  { name: "Garden vegetables", category: "crops", unit: "bundle", file: "garden-vegetables.jpg", description: "Fresh vegetables from the REAP garden." },
  { name: "Pigs and pork", category: "livestock", unit: "kg", file: "pigs.jpg", description: "Pigs raised at the REAP farm. Live or by the kilogram." },
  { name: "Fish", category: "fish", unit: "kg", file: "fish-ponds.jpg", description: "Fish from REAP's fish ponds." },
];

export async function seedProducts(db, dataDir) {
  if (db.prepare("SELECT COUNT(*) AS n FROM products").get().n > 0) return 0;
  let n = 0;
  for (const s of SEED) {
    let image = null;
    const file = path.join(here, "..", "seed", "products", s.file);
    if (fs.existsSync(file)) { try { image = await saveImage(dataDir, fs.readFileSync(file)); } catch { /* skip photo */ } }
    createProduct(db, dataDir, { name: s.name, category: s.category, unit: s.unit, description: s.description, image, price: null, availability: "available" }, "setup");
    n++;
  }
  return n;
}
