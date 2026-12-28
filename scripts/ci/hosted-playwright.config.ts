// Exercise the pages' own browser suite against the server that ships.
import base from '../../apps/login-pages/playwright.config.ts';
import { previewURL, products } from '../../apps/login-pages/products.ts';

export default {
  ...base,
  testDir: '../../apps/login-pages/browser',
  webServer: products.map((product) => {
    const url = previewURL(product);
    return {
      command: `node ../../libs/shared/hosted-app/src/server.ts ${new URL(url).port} ../../apps/login-pages/dist/${product}`,
      url,
      reuseExistingServer: false,
    };
  }),
};
