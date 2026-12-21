const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const Core = require('../assets/core.js');
const root = path.join(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function app(t, addressOnly = false) {
  // Isolated DOM and worker responses; no network, real browser storage, or published data is changed.
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'src/index.html'), 'utf8'), {
    url: 'https://example.invalid/', runScripts: 'dangerously', pretendToBeVisual: true
  });
  t.after(() => dom.window.close());
  const { window } = dom, queries = [], fetched = [];
  const county = name => ({ name, company_count: 2, center: [25, 121], districts: [{ id: 'D1', name: '中壢區', company_count: 2 }], shards: [] });
  const catalog = { schema_version: 2, data_mode: 'official', dataset_version: 'a'.repeat(64), columns: Core.SOURCE_COLUMNS,
    source: {}, counties: { taoyuan: county('桃園市'), taipei: county('臺北市') },
    named_buildings: [
      { id: 'tower', name: '測試商辦大樓', aliases: ['測試商辦'], county_id: 'taoyuan', addresses: ['桃園市中壢區測試路1號', '桃園市中壢區測試路3號'],
        company_count: 2, address_counts: { '桃園市中壢區測試路1號': 1, '桃園市中壢區測試路3號': 1 }, checked_at: '2026-11-13', references: [{ source_id: 'registry' }] },
      { id: 'empty_tower', name: '未收錄企業大樓', aliases: [], county_id: 'taoyuan', addresses: ['桃園市中壢區測試路5號'],
        company_count: 0, address_counts: { '桃園市中壢區測試路5號': 0 }, checked_at: '2026-11-13', references: [{ source_id: 'registry' }] }
    ], building_names_updated_at: '2026-11-13', building_name_sources: { registry: { title: '測試來源', url: 'https://example.invalid/registry' } },
    industry_sections: { '45': '批發業', '46': '批發業', '47': '零售業', '48': '零售業', '62': '電腦程式設計', '63': '資訊服務' },
    enrichment: { '23492169': { market: '上市', stock_code: '5292', phone: '(03)4272889', chairperson: '鄭石治' } } };
  let onMessage;
  if (addressOnly) catalog.named_buildings.push({ ...catalog.named_buildings[0], id: 'door_only', name: '測試路1號', aliases: [],
    name_status: 'address_only', note: '僅核對公開登記地址，名稱待查。' });
  window.fetch = async url => { fetched.push(url); return { ok: true, json: async () => window.JSON.parse(JSON.stringify({ ...catalog,
    data_scope: url.includes('/registry/') ? 'registry' : 'office' })) }; };
  window.Worker = class {
    addEventListener(type, fn) { if (type === 'message') onMessage = fn; }
    postMessage(message) { if (message.type === 'query') queries.push(message); }
    terminate() {}
  };
  window.eval(fs.readFileSync(path.join(root, 'assets/core.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(root, 'assets/app.js'), 'utf8'));
  await pause(20);
  assert.equal(queries.length, 1, 'application initializes without a DOM error');
  const document = window.document, get = id => document.getElementById(id), last = () => queries.at(-1);
  const reply = (rows, id = last().id) => onMessage({ data: { type: 'done', id, rows, count: rows.length,
    districtCounts: { D1: rows.length }, statusCounts: { ALL: rows.length, 尚未拜訪: rows.length }, addressCount: rows.length } });
  return { window, document, get, queries, last, reply, fetched };
}

const company = ['桃園市中壢區中央里中山路８８號１７樓', '23492169', '', '華懋科技股份有限公司', '463188000',
  '0810425', '股份有限公司', 'Y', '433212', '管道工程', '433211', '冷凍、通風、空調系統裝修工程', '', '', '', '', 'D1'];

test('stale tab saves only the changed company and keeps newer records from another tab', async t => {
  const ui = await app(t); ui.reply([company]);
  const key = 'commercial_tax_visit_status_v1';
  ui.window.localStorage.setItem(key, JSON.stringify({ schema_version:1,kind:Core.BACKUP_KIND,
    statuses:{tax_00000001:'已拜訪',tax_23492169:'洽談中'} }));
  ui.window.updateCompanyStatus('tax_23492169','已拜訪');
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem(key)).statuses,
    {tax_00000001:'已拜訪',tax_23492169:'已拜訪'});
});

test('returning from page cache and cross-tab updates refresh the stored visit state', async t => {
  const ui = await app(t), key = 'commercial_tax_visit_status_v1';
  ui.window.localStorage.setItem(key, JSON.stringify({schema_version:1,kind:Core.BACKUP_KIND,statuses:{tax_23492169:'已拜訪'}}));
  ui.window.dispatchEvent(new ui.window.PageTransitionEvent('pageshow',{persisted:true}));
  assert.equal(ui.last().statuses.tax_23492169,'已拜訪');
  ui.window.localStorage.setItem(key, JSON.stringify({schema_version:1,kind:Core.BACKUP_KIND,statuses:{tax_23492169:'洽談中'}}));
  ui.window.dispatchEvent(new ui.window.StorageEvent('storage',{key,storageArea:ui.window.localStorage}));
  assert.equal(ui.last().statuses.tax_23492169,'洽談中');
});

test('silently discarded writes are not reported saved and pending edits survive the next save', async t => {
  const ui = await app(t); ui.reply([company]);
  const proto = Object.getPrototypeOf(ui.window.localStorage), original = proto.setItem;
  proto.setItem = function() {};
  ui.window.updateCompanyStatus('tax_23492169','已拜訪');
  assert.match(ui.get('appNotice').textContent,/無法保存紀錄/);
  ui.window.dispatchEvent(new ui.window.PageTransitionEvent('pageshow',{persisted:true}));
  assert.equal(ui.last().statuses.tax_23492169,'已拜訪');
  proto.setItem = original;
  const second = [...company]; second[1]='00000001'; ui.reply([second]);
  ui.window.updateCompanyStatus('tax_00000001','洽談中');
  const stored = JSON.parse(ui.window.localStorage.getItem('commercial_tax_visit_status_v1'));
  assert.deepEqual(stored.statuses,{tax_23492169:'已拜訪',tax_00000001:'洽談中'});
});

test('cleared storage on resume keeps in-memory records available for backup', async t => {
  const ui = await app(t); ui.reply([company]);
  ui.window.updateCompanyStatus('tax_23492169','已拜訪');
  ui.window.localStorage.clear();
  ui.window.dispatchEvent(new ui.window.PageTransitionEvent('pageshow',{persisted:true}));
  assert.match(ui.get('appNotice').textContent,/已被清除.*下載備份/);
  ui.get('btnDoSearch').click();
  assert.equal(ui.last().statuses.tax_23492169,'已拜訪');
});

test('explicit validated backup restore can replace unreadable storage and retains current changes', async t => {
  const ui = await app(t); ui.reply([company]);
  ui.window.updateCompanyStatus('tax_23492169','已拜訪');
  ui.window.localStorage.setItem('commercial_tax_visit_status_v1','broken JSON');
  ui.window.dispatchEvent(new ui.window.PageTransitionEvent('pageshow',{persisted:true}));
  const backup = {schema_version:1,kind:Core.BACKUP_KIND,dataset_version:'a'.repeat(64),
    exported_at:'2026-12-21T00:00:00Z',statuses:{tax_00000001:'洽談中'}};
  Object.defineProperty(ui.get('inputRestore'),'files',{value:[{size:500,text:async()=>JSON.stringify(backup)}]});
  ui.get('inputRestore').dispatchEvent(new ui.window.Event('change')); await pause(20);
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem('commercial_tax_visit_status_v1')).statuses,
    {tax_23492169:'已拜訪',tax_00000001:'洽談中'});
});

test('failed corrupt-storage restore can be retried and preserves another tabs newly repaired records', async t => {
  const ui = await app(t); ui.reply([company]);
  const key='commercial_tax_visit_status_v1';
  ui.window.localStorage.setItem(key,'broken');
  ui.window.updateCompanyStatus('tax_23492169','已拜訪');
  const backup={schema_version:1,kind:Core.BACKUP_KIND,dataset_version:'a'.repeat(64),
    exported_at:'2026-12-21T00:00:00Z',statuses:{tax_00000001:'洽談中'}};
  Object.defineProperty(ui.get('inputRestore'),'files',{get:()=>[{size:500,text:async()=>JSON.stringify(backup)}]});
  const proto=Object.getPrototypeOf(ui.window.localStorage),original=proto.setItem;
  proto.setItem=function(){throw new Error('quota');};
  ui.get('inputRestore').dispatchEvent(new ui.window.Event('change')); await pause(20);
  assert.equal(ui.window.localStorage.getItem(key),'broken');
  proto.setItem=original;
  ui.window.localStorage.setItem(key,JSON.stringify({schema_version:1,kind:Core.BACKUP_KIND,statuses:{tax_00000002:'已拜訪'}}));
  ui.get('inputRestore').dispatchEvent(new ui.window.Event('change')); await pause(20);
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem(key)).statuses,
    {tax_00000002:'已拜訪',tax_23492169:'已拜訪',tax_00000001:'洽談中'});
});

test('partial loss on resume keeps all in-memory records available for recovery', async t => {
  const ui=await app(t); ui.reply([company]);ui.window.updateCompanyStatus('tax_23492169','已拜訪');
  ui.window.localStorage.setItem('commercial_tax_visit_status_v1',JSON.stringify({schema_version:1,kind:Core.BACKUP_KIND,statuses:{tax_00000001:'洽談中'}}));
  ui.window.dispatchEvent(new ui.window.PageTransitionEvent('pageshow',{persisted:true}));
  assert.match(ui.get('appNotice').textContent,/部分拜訪紀錄已被清除/);
  ui.get('btnDoSearch').click();assert.equal(ui.last().statuses.tax_23492169,'已拜訪');
});

test('defaults are visible, suggestions use returned companies, and full details remain available', async t => {
  const ui = await app(t);
  assert.equal(ui.last().filters.capital, 'MIN_10M');
  assert.equal(ui.last().filters.market, 'ALL');
  assert.match(ui.get('activeFilters').textContent, /資本額 1,000 萬以上/);
  assert.match(ui.get('searchScope').textContent, /桃園市/);
  ui.get('searchInput').value = '華懋 中壢'; ui.get('btnDoSearch').click(); ui.reply([company]);
  assert.equal(ui.last().filters.query, '華懋 中壢');
  assert.equal(ui.get('searchSuggestions').children[0].value, company[3]);
  assert.match(ui.get('searchSuggestions').children[0].label, /23492169.*5292/);
  const details = ui.document.querySelector('.company-details');
  assert.equal(details.open, false);
  assert.match(details.textContent, /463,188,000 元/);
  assert.match(details.textContent, /冷凍、通風/);
  assert.match(details.textContent, /是（Y）/);
  const options = [...ui.get('industrySelect').options];
  assert.equal(options.filter(option => option.textContent === '批發業').length, 1);
  assert.equal(options.find(option => option.textContent === '批發業').value, '45,46');
});

test('market and visit selections combine; district and county changes retain the search', async t => {
  const ui = await app(t);
  ui.get('searchInput').value = '華懋 中壢'; ui.get('btnDoSearch').click();
  ui.document.querySelector('[data-market="LISTED"]').click();
  ui.document.querySelector('[data-status="尚未拜訪"]').click();
  ui.window.openBuildingDirectory(company[0]);
  const oldId = ui.last().id;
  ui.document.querySelector('#districtNavBar [data-value="D1"]').click();
  assert.equal(ui.last().filters.query, '華懋 中壢');
  assert.equal(ui.last().filters.market, 'LISTED');
  assert.equal(ui.last().filters.status, '尚未拜訪');
  assert.equal(ui.last().filters.address, '');
  ui.window.switchCounty('taipei');
  assert.equal(ui.last().countyId, 'taipei');
  assert.equal(ui.last().filters.district, 'all');
  assert.equal(ui.last().filters.query, '華懋 中壢');
  assert.equal(ui.last().filters.market, 'LISTED');
  assert.equal(ui.last().filters.status, '尚未拜訪');
  ui.reply([company], oldId);
  assert.equal(ui.document.querySelectorAll('.company-card').length, 0, 'old county response is ignored');
});

test('empty results offer targeted recovery, while clear-all and restore-default remain distinct', async t => {
  const ui = await app(t);
  ui.get('searchInput').value = '不存在'; ui.get('btnDoSearch').click(); ui.reply([]);
  assert.match(ui.get('clientList').textContent, /桃園市.*資本額/s);
  assert.match(ui.get('clientList').textContent, /不存在/);
  const removeCapital = [...ui.document.querySelectorAll('.empty-actions button')].find(node => node.textContent.includes('取消資本額'));
  removeCapital.click();
  assert.equal(ui.last().filters.capital, 'ALL');
  assert.equal(ui.last().filters.query, '不存在');
  ui.get('btnResetFilter').click();
  assert.equal(ui.last().filters.capital, 'MIN_10M'); assert.equal(ui.last().filters.query, '');
  ui.get('btnClearFilters').click();
  assert.equal(ui.last().filters.capital, 'ALL'); assert.equal(ui.last().countyId, 'taoyuan');
});

test('Chinese composition never sends an unfinished query or treats candidate Enter as search', async t => {
  const ui = await app(t), input = ui.get('searchInput');
  input.dispatchEvent(new ui.window.CompositionEvent('compositionstart'));
  input.value = '華'; input.dispatchEvent(new ui.window.InputEvent('input', { isComposing: true }));
  input.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
  await pause(350); assert.equal(ui.queries.length, 1);
  input.value = '華懋'; input.dispatchEvent(new ui.window.CompositionEvent('compositionend'));
  input.dispatchEvent(new ui.window.InputEvent('input'));
  await pause(350); assert.equal(ui.queries.length, 2);
  assert.equal(ui.last().filters.query, '華懋');
});

test('help opens from the visible control, closes with Escape and restores keyboard focus', async t => {
  const ui = await app(t), trigger = ui.document.querySelector('.search-help-row button');
  trigger.focus(); trigger.click();
  assert.equal(ui.get('modalHelp').style.display, 'flex');
  assert.equal(ui.get('appContainer').inert, true);
  ui.document.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(ui.get('modalHelp').hidden, true);
  assert.equal(ui.document.activeElement, trigger);
});

test('building directory works before company search finishes and selection preserves only capital', async t => {
  const ui = await app(t);
  ui.window.switchCounty('taipei');
  ui.get('searchInput').value = '別的公司'; ui.get('btnDoSearch').click();
  ui.document.querySelector('[data-market="LISTED"]').click();
  ui.document.querySelector('[data-status="已拜訪"]').click();
  ui.get('btnBuildingMode').click();
  assert.equal(ui.get('modalBuilding').style.display, 'flex');
  assert.equal(ui.document.querySelectorAll('#directoryRows .building-directory-entry').length, 2);
  assert.match(ui.get('directoryRows').textContent, /本期企業名單未收錄.*不代表沒有企業/);
  ui.get('directorySearch').value = '測試商辦'; ui.get('directorySearch').dispatchEvent(new ui.window.Event('input'));
  assert.equal(ui.document.querySelectorAll('#directoryRows .building-directory-entry').length, 1);
  ui.document.querySelector('#directoryRows .building-directory-entry').click();
  await pause(20);
  assert.equal(ui.last().countyId, 'taoyuan'); assert.equal(ui.last().filters.buildingId, 'tower');
  assert.equal(ui.last().filters.query, ''); assert.equal(ui.last().filters.capital, 'MIN_10M');
  assert.equal(ui.last().filters.market, 'ALL'); assert.equal(ui.last().filters.status, 'ALL');
  assert.equal(ui.get('searchInput').value, '');
  assert.match(ui.get('activeFilters').textContent, /測試商辦大樓/);
  assert.equal(ui.document.querySelector('#selectedBuilding a').href, 'https://example.invalid/registry');
  ui.document.querySelector('#selectedBuilding button').click();
  assert.equal(ui.last().filters.buildingId, 'tower'); assert.equal(ui.last().filters.capital, 'ALL');
  ui.window.switchCounty('taipei'); assert.equal(ui.last().filters.buildingId, '');
});

test('main search offers name candidates even when company filters return nothing', async t => {
  const ui = await app(t);
  ui.get('searchInput').value = '測試商辦'; ui.get('btnDoSearch').click(); ui.reply([]);
  assert.match(ui.get('buildingCandidates').textContent, /測試商辦大樓/);
  ui.document.querySelector('#buildingCandidates .building-directory-entry').click();
  await pause(20);
  assert.equal(ui.last().filters.buildingId, 'tower'); assert.equal(ui.last().filters.query, '');
  ui.document.querySelector('#districtNavBar [data-value="D1"]').click(); assert.equal(ui.last().filters.buildingId, '');
  ui.get('btnBuildingMode').click(); ui.get('directorySearch').value = '尚未查證名稱';
  ui.get('directorySearch').dispatchEvent(new ui.window.Event('input'));
  assert.match(ui.get('directoryRows').textContent, /尚未收錄.*改用街道門牌/);
});

test('desktop views keep the search and allow a full-width list; national directory shows county coverage', async t => {
  const ui = await app(t);
  assert.ok(ui.get('appContainer').classList.contains('mobile-split'));
  ui.get('searchInput').value = '華懋'; ui.get('btnDoSearch').click(); ui.reply([company]);
  ui.get('clientList').scrollTop = 180;
  ui.get('btnDesktopList').click();
  assert.ok(ui.get('appContainer').classList.contains('mobile-list'));
  assert.equal(ui.get('btnDesktopList').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.get('searchInput').value, '華懋'); assert.equal(ui.get('btnViewList').getAttribute('aria-pressed'), 'true');
  ui.get('btnDesktopMap').click(); assert.ok(ui.get('appContainer').classList.contains('mobile-map'));
  ui.get('btnDesktopSplit').click(); assert.ok(ui.get('appContainer').classList.contains('mobile-split'));
  ui.get('btnDoSearch').click(); assert.equal(ui.get('clientList').scrollTop, 0);
  ui.get('btnBuildingMode').click();
  ui.get('directoryCounty').value = 'taipei'; ui.get('directoryCounty').dispatchEvent(new ui.window.Event('change'));
  assert.match(ui.get('directoryRows').textContent, /名稱仍待核對/);
  ui.document.querySelector('#directoryRows button').click();
  assert.equal(ui.last().countyId, 'taipei'); assert.equal(ui.last().filters.query, '');
});

test('address-only entries are never presented as verified building names', async t => {
  const ui = await app(t, true); ui.get('btnBuildingMode').click();
  assert.match(ui.get('bldModalSubtitle').textContent, /2 棟已核對名稱、1 個僅核對門牌/);
  const option = [...ui.get('directoryCounty').options].find(item => item.value === 'taoyuan');
  assert.match(option.textContent, /2 棟名稱已核對、1 個門牌已核對，名稱待查/);
  const entry = [...ui.document.querySelectorAll('#directoryRows .building-directory-entry')].find(node => node.textContent.includes('名稱待查'));
  entry.click(); await pause(20); assert.equal(ui.last().filters.buildingId, 'door_only');
  assert.match(ui.get('selectedBuilding').textContent, /僅核對公開登記地址/);
  assert.equal(ui.document.querySelector('#selectedBuilding summary').textContent, '門牌登記來源');
});

test('full registration scope retains search and capital; failures preserve the previous scope', async t => {
  const ui = await app(t);
  ui.get('searchInput').value = '街道關鍵字'; ui.get('btnDoSearch').click();
  ui.get('dataScope').value = 'registry'; ui.get('dataScope').dispatchEvent(new ui.window.Event('change'));
  await pause(20);
  assert.ok(ui.fetched.includes('data/registry/catalog.json'));
  assert.equal(ui.get('dataScope').value, 'registry');
  assert.equal(ui.last().filters.query, '街道關鍵字'); assert.equal(ui.last().filters.capital, 'MIN_10M');
  assert.match(ui.get('searchScope').textContent, /完整營業中登記/);
  ui.window.fetch = async () => { throw new Error('offline'); };
  ui.get('dataScope').value = 'office'; ui.get('dataScope').dispatchEvent(new ui.window.Event('change')); await pause(20);
  assert.equal(ui.get('dataScope').value, 'registry');
  assert.match(ui.get('appNotice').textContent, /載入失敗.*保留原範圍/);
});
