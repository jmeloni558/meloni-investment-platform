// Exercise the same report controls and CSS cascade as the app with a local, synthetic BPO.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('playwright');

test('all six General BPO comparable rows show the full bath count', async t => {
  const app = fs.readFileSync('app-core.html', 'utf8');
  const styles = app.match(/<link rel="stylesheet" href="[^"]+">/g).join('\n');
  const script = app.match(/<script src="bpo-workspace\.[^"]+"><\/script>/)[0];
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'msedge'});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const html = `<!doctype html><meta charset="utf-8">${styles}<main class="shell"></main>${script}`;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://localhost') return route.abort();
    if (url.pathname === '/') return route.fulfill({contentType:'text/html', body:html});
    return route.fulfill({path:'.' + url.pathname});
  });
  const values = {_clientTemplate:'general', 'sold.0.baths':'2.5'};
  for (const kind of ['sold', 'active']) {
    for (let i = 1; i <= 3; i++) {
      values[`${kind}.${i}.beds`] = '3';
      values[`${kind}.${i}.rooms`] = '10';
      values[`${kind}.${i}.baths`] = ['2.5','3.5','10.5'][i-1];
      values[`${kind}.${i}.adj_rooms`] = '15000';
    }
  }
  await page.addInitScript(field_values => {
    window.cloudUser = {id:'fixture'};
    window.cloudClient = {
      rpc: async name => ({data:name === 'bpo_enabled'}),
      from: () => {
        const q = {select:()=>q, eq:()=>q, single:async()=>({data:{id:'fixture',field_values}})};
        return q;
      }
    };
  }, values);
  await page.goto('http://localhost/?bpo-step=6');
  await page.evaluate(() => window.PropertyThesisBPO.open('fixture'));
  const baths = page.locator('.pt-bpo-fields input[data-bpo-field$=".baths"]:not([data-bpo-field*=".0."])');
  assert.equal(await baths.count(), 6);
  for (const width of [1360, 390]) {
    await page.setViewportSize({width, height:900});
    const rows = await baths.evaluateAll(inputs => inputs.map(el => {
      const prefix = el.dataset.bpoField.slice(0, -'baths'.length);
      const cells = ['rooms','beds','baths','adj_rooms'].map(key =>
        document.querySelector(`[data-bpo-field="${prefix}${key}"]`));
      const style = getComputedStyle(el);
      return {
        name:el.dataset.bpoField, value:el.value, width:el.clientWidth,
        padding:style.padding, overflow:cells.filter(c => c.scrollWidth > c.clientWidth).map(c => c.dataset.bpoField),
        overlap:cells.some((c,i) => i && c.getBoundingClientRect().left < cells[i-1].getBoundingClientRect().right)
      };
    }));
    for (const row of rows) {
      assert.equal(row.value, values[row.name]);
      assert.deepEqual(row.overflow, [], JSON.stringify(row));
      assert.equal(row.overlap, false, row.name);
    }
  }
});
