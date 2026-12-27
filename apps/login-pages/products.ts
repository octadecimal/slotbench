export const products = ["animatica", "mechanaria"] as const;

export function productMode(mode: string) {
  const product = products.find((product) => product === mode);
  if (!product) throw new Error("Select animatica or mechanaria.");
  return product;
}

export function previewURL(product: (typeof products)[number]) {
  return `http://127.0.0.1:${4392 + products.indexOf(product)}`;
}
