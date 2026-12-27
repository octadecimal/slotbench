import { build } from "vite";
import { products } from "../products.ts";

for (const mode of products) await build({ mode });
