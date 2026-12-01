import { test, expect } from '@playwright/test';
const product = {
  id: '10000000-0000-4000-8000-000000000001',
  canonicalSku: 'COA-TEST',
  compound: 'Test',
  name: 'Coverage pilot',
  wholesaleStarter: 100,
  wholesalePro: 100,
  wholesaleVolume: 100,
  suggestedRetail: 100,
  status: 'in_stock',
  isPublished: true,
  archived: false,
  sellingUnit: 'kits',
  updatedAt: '2026-11-30T00:00:00.000Z',
};
for (const mobile of [false, true])
  test(`multi-PDF single save retains inputs through conflict (${mobile ? 'mobile' : 'desktop'})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() =>
      localStorage.setItem(
        'ruostack_admin_session',
        JSON.stringify({
          access:
            'x.' +
            btoa(
              JSON.stringify({
                realm: 'admin',
                role: 'operations',
                sub: '10000000-0000-4000-8000-000000000002',
              }),
            ) +
            '.x',
          refresh: 'test',
          generation: 'test',
        }),
      ),
    );
    let coverageLoads = 0;
    let calls = 0,
      files = 0;
    const saved: any[] = [];
    await page.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      let body: unknown = {};
      let status = 200;
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*',
            'access-control-allow-methods': '*',
          },
        });
        return;
      }
      if (path === '/api/admin/catalog') body = { products: [product] };
      else if (path.endsWith('/coverage')) {
        coverageLoads++;
        body = {
          product: { ...product, wholesaleStarter: calls === 0 ? 250 : 300 },
          editVersion: product.updatedAt,
          sellingUnit: 'kits',
          inventoryFresh: true,
          physicalQuantity: 0,
          rows:
            calls === 0
              ? []
              : [
                  {
                    id: '10000000-0000-4000-8000-000000000009',
                    revisionId: '10000000-0000-4000-8000-000000000008',
                    filename: 'Concurrent.pdf',
                    quantity: 50,
                  },
                ],
          summary: {
            state: 'none',
            onHand: 500,
            covered: 0,
            uncovered: 500,
            snapshotId: '10000000-0000-4000-8000-000000000003',
            reports: [],
          },
        };
      } else if (path.endsWith('/coas')) body = { revisions: [] };
      else if (path.endsWith('/lots')) body = { lots: [], lotTracking: false };
      else if (path === '/api/admin/coas/intents')
        body = { id: '10000000-0000-4000-8000-000000000004' };
      else if (path.endsWith('/uploads')) {
        files++;
        body = {
          id: `10000000-0000-4000-8000-00000000000${files + 4}`,
          uploadUrl: `http://127.0.0.1:4182/upload-test/${files}`,
        };
      } else if (path === '/api/admin/catalog/save-with-coas') {
        saved.push(route.request().postDataJSON());
        calls++;
        if (calls === 1) {
          status = 409;
          body = {
            code: 'edit_conflict',
            message:
              'Product changed. Refresh inventory and review retained inputs.',
          };
        } else body = { product, delivery: 'pending' };
      } else if (path.endsWith(product.id)) body = product;
      else if (path.includes('writeback'))
        body = { jobs: [], pending: 0, failed: 0 };
      await route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body),
      });
    });
    await page.route('**/upload-test/*', (route) =>
      route.fulfill({ status: 200, body: '' }),
    );
    await page.goto(`/catalog?product=${product.id}`);
    const section = page.getByRole('region', { name: 'Product COA coverage' });
    await expect(section).toBeVisible();
    await section.locator('input[type=file]').setInputFiles([
      {
        name: 'Report A.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.7\n%%EOF'),
      },
      {
        name: 'Report B.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.7\n%%EOF'),
      },
    ]);
    await page.getByLabel('Quantity covered by Report A.pdf').fill('200');
    await page.getByLabel('Quantity covered by Report B.pdf').fill('300');
    await expect(
      section.getByText('500 kits on hand · 500 covered'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Unpublish', exact: true }),
    ).toBeDisabled();
    await page
      .getByRole('button', { name: 'Save product', exact: true })
      .click();
    await expect(
      page.getByText(
        'Product changed. Refresh inventory and review retained inputs.',
      ),
    ).toBeVisible();
    await expect(
      page.getByLabel('Quantity covered by Report A.pdf'),
    ).toHaveValue('200');
    await page
      .getByRole('button', {
        name: 'Refresh inventory and edit version (keep inputs)',
      })
      .click();
    await page
      .getByRole('button', { name: 'Save product', exact: true })
      .click();
    await expect(section).not.toBeVisible();
    expect(saved).toHaveLength(2);
    expect(saved[0].fields.wholesale_starter).toBe(250);
    expect(saved[1].rows.map((r: any) => r.quantity)).toEqual([200, 300, 50]);
    expect(saved[1].fields.wholesale_starter).toBe(300);
    expect(
      saved[1].rows.some(
        (r: any) => r.id === '10000000-0000-4000-8000-000000000009',
      ),
    ).toBe(true);
    expect(files).toBe(2);
    expect(errors).toEqual([]);
  });

test('customer coverage renders two downloadable reports without quantity guesses', async ({
  page,
  context,
}) => {
  const component = `/@fs/${process.cwd()}/apps/brand-web/src/screens/coas/CatalogLotCoas.tsx`;
  await page.route('**/coverage-browser-harness', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<html><body><div id="root"></div><script type="module">
 import React from '/node_modules/.vite/deps/react.js';
 import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';const {createRoot}=ReactDOM;
 import RefreshRuntime from '/@react-refresh';
 RefreshRuntime.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;
 const {CatalogLotCoas}=await import('${component}');
 createRoot(document.getElementById('root')).render(React.createElement(CatalogLotCoas,{reports:[],unit:'kits',coverage:{state:'reconciling',onHand:450,covered:null,uncovered:null,reports:[{publicId:'a',title:'Report A.pdf',quantity:null,lab:null,testDate:null,lots:[]},{publicId:'b',title:'Report B.pdf',quantity:null,lab:null,testDate:null,lots:[]}]}}));
 </script></body></html>`,
    }),
  );
  await context.route('**/coa/*/view', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: 'PDF viewing endpoint reached',
    }),
  );
  await context.route('**/coa/*/download', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: 'PDF download endpoint reached',
    }),
  );
  await page.goto('/coverage-browser-harness');
  await page.getByText('COAs (2)').click();
  await expect(
    page.getByText('COA quantities are being reconciled'),
  ).toBeVisible();
  await expect(page.getByText(/Covers \d/)).toHaveCount(0);
  const viewPromise = page.waitForEvent('popup');
  await page
    .getByRole('link', { name: 'View Report A.pdf', exact: true })
    .click();
  const view = await viewPromise;
  await expect(view).toHaveURL(/\/coa\/a\/view$/);
  await view.close();
  const downloadPromise = page.waitForEvent('popup');
  await page
    .getByRole('link', { name: 'Download Report B.pdf', exact: true })
    .click();
  const download = await downloadPromise;
  await expect(download).toHaveURL(/\/coa\/b\/download$/);
  await download.close();
});
