'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

for (const mobile of [false,true]) test('Automations on '+(mobile?'field':'desktop')+' dashboard shows confirmed states, handles errors and requires opt-in',async t=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:mobile?375:1366,height:mobile?812:900},offline:true,serviceWorkers:'block'});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',route=>{
    const {origin,pathname}=new URL(route.request().url());
    if (origin==='http://localhost' && pathname==='/')
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><style>body{font:16px system-ui}</style><main class="shell"><div id="appNavShell"><button id="appNavNew">New</button></div><nav id="fieldViews"><button id="fieldPhotos">Photos</button></nav><div id="fieldDashboardHost"></div></main>'});
    if (origin==='http://localhost' && pathname==='/dashboard-automations.mjs')
      return route.fulfill({contentType:'text/javascript',path:path.resolve('dashboard-automations.mjs')});
    errors.push('Unexpected request');return route.abort();
  });
  await page.goto('http://localhost/');
  await page.evaluate(mobile=>{
    if(mobile) document.querySelector('main').classList.remove('shell');
    const session={user:{id:'synthetic'}};
    const timer=window.setInterval;
    window.setInterval=(fn,ms)=>{
      if(ms===30000)window.refreshAutomations=fn;
      return timer(fn,ms);
    };
    const rows=['stewart','folders','exports','maps','outlook','invoices','letters'].map(code=>({
      code,revision:1,enabled:code!=='stewart',checked:null,connected:false,verified:0,review:0,slots:1
    }));
    window.fixture={rows,changes:[],failure:false};
    const db={
      auth:{getSession:async()=>({data:{session}}),onAuthStateChange(fn){window.signOut=()=>fn('SIGNED_OUT',null);}},
      from(table){
        const builder={select(){return this;},eq(){return this;},is(){return this;},order(){return this;},in(){return this;},
          maybeSingle:async()=>({data:{photo_owner:'synthetic'}}),range:async()=>({data:[]}),
          then(resolve){resolve({data:[],count:0});}};
        return builder;
      },
      async rpc(name,args){
        if(name==='inspection_sync_status')return {data:[]};
        if(name==='set_dashboard_automation'){
          const row=rows.find(r=>r.code===args.p_code);
          fixture.changes.push(args);
          if(fixture.failure || row.revision!==args.p_revision)return {error:true};
          row.revision++;row.enabled=args.p_enabled;
        }else if(name!=='dashboard_automations')throw Error('Unexpected RPC');
        return {data:structuredClone(rows)};
      }
    };
    window.PropertyThesisSession={getClient:()=>db};
    if(mobile)window.PropertyThesisFieldApp={canShowDashboard:()=>true,startOnDashboard:true,recordView(){}};
  },mobile);
  if(mobile)await page.addStyleTag({path:'photos.css'});
  await page.addStyleTag({path:'order-dashboard.css'});
  await page.addScriptTag({content:fs.readFileSync('order-dashboard.js','latin1')});
  const open=page.getByRole('button',{name:'Automations',exact:true});
  await open.click();
  const panel=page.getByRole('dialog',{name:'Automations'}), refresh=panel.getByRole('button',{name:'Refresh'});
  const toggle=name=>panel.getByRole('switch',{name,exact:true});
  const stewart=toggle('Stewart photos'),maps=toggle('Inspection addresses');
  await panel.getByText('6 of 7 turned on').waitFor();
  assert.equal(await panel.getByRole('switch').count(),7);
  assert.ok(await stewart.isDisabled());
  assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().right<=innerWidth));
  if(process.env.PT_SCREEN_DIR && !mobile) {
    await page.setViewportSize({width:1100,height:1600});
    await panel.screenshot({path:path.join(process.env.PT_SCREEN_DIR,'automations.png')});
    await page.setViewportSize({width:1366,height:900});
  }
  assert.deepEqual(await page.evaluate(()=>fixture.changes),[]);
  await page.evaluate(()=>Object.assign(fixture.rows[0],{standby:true,slots:0,phase:'ready'}));
  await refresh.click();
  await panel.getByText(/Connected .*0 approved orders/).waitFor();
  await stewart.click();
  await panel.getByText(/No orders or photos will be accessed/).waitFor();
  await panel.getByRole('button',{name:'Turn on',exact:true}).click();
  await panel.getByText(/Waiting for orders/).waitFor();
  assert.equal(await stewart.getAttribute('aria-checked'),'true');
  await stewart.click();
  await panel.getByText('6 of 7 turned on').waitFor();
  assert.equal(await stewart.getAttribute('aria-checked'),'false');
  assert.deepEqual(await page.evaluate(()=>fixture.changes.map(c=>c.p_enabled)),[true,false]);
  await page.evaluate(()=>Object.assign(fixture.rows[0],{automatic:true,standby:false,online:true,phase:'auto-start'}));
  await refresh.click();
  await panel.getByText(/Paused .*Automatic matching/).waitFor();
  await stewart.click();
  await panel.getByText(/Watch future PT Photos completions/).waitFor();
  await panel.getByRole('button',{name:'Turn on',exact:true}).click();
  await panel.getByText('7 of 7 turned on').waitFor();
  await page.evaluate(()=>Object.assign(fixture.rows[0],{phase:'auto-watch',slots:2,verified:1,review:1}));
  await refresh.click();
  await panel.getByText(/Watching .*Automatic matching .*1 verified .*1 to review/).waitFor();
  await page.evaluate(()=>fixture.rows[0].online=false);
  await refresh.click();
  await panel.getByText(/Laptop01 offline/).waitFor();
  await stewart.click();
  await panel.getByText('6 of 7 turned on').waitFor();
  assert.ok(await stewart.isDisabled());
  await page.evaluate(()=>{
    fixture.changes=[];
    Object.assign(fixture.rows[0],{automatic:false,connected:true,standby:false,slots:1,verified:0,review:0,phase:'ready',revision:1});
  });
  await refresh.click();
  await stewart.click();
  await panel.getByText(/Reports stay unsubmitted/).waitFor();
  if(process.env.PT_SCREEN_DIR)await page.screenshot({path:path.join(process.env.PT_SCREEN_DIR,mobile?'mobile.png':'desktop.png')});
  await panel.getByRole('button',{name:'Cancel'}).click();
  assert.deepEqual(await page.evaluate(()=>fixture.changes),[]);
  await stewart.click();
  await panel.getByRole('button',{name:'Turn on',exact:true}).click();
  await panel.getByText('7 of 7 turned on').waitFor();
  assert.equal(await stewart.getAttribute('aria-checked'),'true');
  await page.evaluate(()=>{fixture.rows[0].phase='watching';refreshAutomations();});
  await panel.getByText(/Watching .*1 approved/).waitFor();
  await stewart.click();
  await panel.getByText('6 of 7 turned on').waitFor();
  await maps.click();
  await panel.getByText('5 of 7 turned on').waitFor();
  assert.deepEqual(await page.evaluate(()=>fixture.changes),[
    {p_code:'stewart',p_enabled:true,p_revision:1},{p_code:'stewart',p_enabled:false,p_revision:2},
    {p_code:'maps',p_enabled:false,p_revision:1}
  ]);
  await panel.getByRole('button',{name:'Close'}).click();
  await panel.waitFor({state:'detached'});
  await open.click();
  await panel.getByText('5 of 7 turned on').waitFor();
  assert.equal(await maps.getAttribute('aria-checked'),'false');
  await page.evaluate(()=>{fixture.rows.find(r=>r.code==='maps').revision++});
  await maps.click();
  await panel.getByRole('button',{name:'Turn on',exact:true}).click();
  await panel.getByText('Status unavailable',{exact:true}).first().waitFor();
  assert.equal(await panel.getByRole('switch').count(),0);
  await refresh.click();
  await panel.getByText('5 of 7 turned on').waitFor();
  assert.equal(await maps.getAttribute('aria-checked'),'false');
  await page.evaluate(()=>signOut());
  await panel.waitFor({state:'detached'});
  assert.equal(await open.count(),0);
  assert.deepEqual(errors,[]);
});
