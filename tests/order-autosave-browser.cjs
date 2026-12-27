const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const source=fs.readFileSync('order-dashboard.js','latin1');
async function scenario(browser,mobile){
 const page=await browser.newPage({viewport:{width:mobile?390:1280,height:850},timezoneId:mobile?'Asia/Tokyo':'America/Los_Angeles'});
 const errors=[];page.on('pageerror',err=>errors.push(err.message));
 await page.route('http://localhost/autosave-fixture',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
 await page.goto('http://localhost/autosave-fixture');
 await page.setContent('<div id="appNavShell"><button id="appNavNew"></button></div><nav id="fieldViews"><button id="fieldPhotos">Photos</button></nav><div id="fieldDashboardHost"></div>');
 await page.evaluate(mobile=>{
  const row={id:'one',address:'Test address',kind:'Marketing Photos',client:'Client',due:'2026-11-12',notes:'',updated_at:'1'};
  window.writes=[];window.inserts=[];window.testRow=row;window.mapStatuses=[{address:row.address,wanted:true,status:'pending'}];
  const realInterval=window.setInterval;window.setInterval=(fn,ms)=>{if(fn.name==='refreshAppointments')window.pollCalendar=fn;else if(ms===15000)window.refreshMaps=fn;return realInterval(fn,ms)};
  function builder(table){
   let patch,conditions={},ids;
   const q={select(){return q},eq(k,v){conditions[k]=v;return q},is(){return q},in(k,v){ids=v;return q},order(){return q},update(v){patch=v;return q},range:async()=>({data:[{...row}]}),
    insert:async v=>{inserts.push(v);return{}},maybeSingle:async()=>{
     if(table==='order_members')return {data:{photo_owner:'u'}};
     if(!patch)return {data:{...row}};
     writes.push(patch);await new Promise(r=>setTimeout(r,300));
     if(conditions.updated_at!==row.updated_at)return {data:null};
     Object.assign(row,patch,{updated_at:String(+row.updated_at+1)});return {data:{...row}};
    },
    then(resolve){resolve({data:table==='field_orders'&&ids?.includes(row.id)?[{...row}]:table==='order_clients'?[{name:'Client',listed:true}]:[],count:0})}};
   return q;
  }
  window.PropertyThesisSession={getClient:()=>({auth:{getSession:async()=>({data:{session:{user:{id:'u'}}}}),onAuthStateChange(){}},from:builder,rpc:name=>name==='inspection_sync_status'?Promise.resolve({data:window.mapStatuses}):({maybeSingle:async()=>({data:{pending:false}})})})};
  if(mobile)window.PropertyThesisFieldApp={canShowDashboard:()=>true,startOnDashboard:true,recordView(){}};
 },mobile);
 if(mobile){
  await page.addStyleTag({content:fs.readFileSync('photos.css','utf8')});
  }
 await page.addStyleTag({content:fs.readFileSync('order-dashboard.css','utf8')});
 await page.addScriptTag({content:source});
 await page.locator('[data-maps-pending]').waitFor({state:'visible'});
 assert.equal(await page.locator('[data-maps-address]').isHidden(),true);
 await page.evaluate(()=>{mapStatuses=[{address:testRow.address,wanted:true,status:'issue',reason:'Sync delayed'}];refreshMaps()});
 await page.locator('[data-maps-address]').waitFor({state:'visible'});
 assert.equal(await page.locator('[data-maps-pending]').isHidden(),true);
 await page.evaluate(()=>{mapStatuses=[];refreshMaps()});
 await page.locator('[data-maps-address]').waitFor({state:'hidden'});
 assert.equal(await page.locator('[data-maps-pending]').isHidden(),true);
 // Returning to the dashboard picks up imported Outlook edits without writes.
 await page.evaluate(()=>{
   Object.assign(testRow,{appointment:'2026-12-28T15:00:00Z',appointment_minutes:60,appointment_window:true,updated_at:'2'});
   document.dispatchEvent(new Event('visibilitychange'));
 });
 const appt=page.locator('.od-order-appointment');
 await appt.waitFor({state:'attached',timeout:4000});
 assert.match(await appt.textContent(),/Appt Mon.*12\/28.*10:00.*11:00 AM ET/);
 await page.locator('[data-order]').first().click();
 await page.evaluate(async()=>{
   Object.assign(testRow,{appointment:'2026-12-28T16:00:00Z',appointment_minutes:90,updated_at:'3'});
   await pollCalendar();
 });
 assert.equal(await page.locator('#od-appointment').inputValue(),'2026-12-28T11:00');
 assert.equal(await page.locator('#od-appointment-end').inputValue(),'12:30');
 assert.match(await appt.textContent(),/Appt Mon.*12\/28.*11:00.*12:30 PM ET/);
 assert.equal(await page.evaluate(()=>writes.length),0);
 await page.evaluate(async()=>{
   Object.assign(testRow,{appointment:null,appointment_window:false,updated_at:'4'});
   await pollCalendar();
 });
 assert.equal(await appt.count(),0);
 assert.equal(await page.locator('#od-appointment').inputValue(),'');
 assert.equal(await page.locator('#od-appointment-end').inputValue(),'');
 assert.equal(await page.evaluate(()=>writes.length),0);
 assert.ok(await page.locator('#od-save').isHidden());
 await page.locator('#od-notes').fill('First');await page.waitForFunction(()=>writes.length===1);
 await page.locator('#od-notes').fill('Final');await page.locator('#od-showingtime-requested').check();
 await page.waitForFunction(()=>testRow.notes==='Final' && testRow.showingtime_requested===true);
 assert.ok(await page.locator('#od-details').isVisible());
 const flags=page.locator('.od-summary .od-order-flag');
 assert.equal(await flags.count(),0);
 const flagBoxes=await Promise.all(['photos','appointment-needed','vacant','velocity'].map(id=>page.locator('#od-'+id).boundingBox()));
 assert.equal(flagBoxes[2].y,flagBoxes[3].y);assert.ok(flagBoxes[2].y>flagBoxes[0].y);
 await page.locator('#od-vacant').check();await page.locator('#od-velocity').check();
 await page.waitForFunction(()=>testRow.vacant && testRow.velocity);
 assert.deepEqual(await flags.allTextContents(),['Vacant','Velocity']);
 assert.equal(await flags.first().evaluate(e=>getComputedStyle(e).color),'rgb(171, 24, 38)');
 await page.locator('#od-velocity').uncheck();await page.waitForFunction(()=>testRow.velocity===false);
 assert.deepEqual(await flags.allTextContents(),['Vacant']);
 await page.locator('#od-gate-code').fill('1234');
 if(mobile){
   assert.ok(await page.locator('#od-main-open').isHidden());
   assert.ok(await page.locator('#od-search').isHidden());
   await page.locator('#od-notes').scrollIntoViewIfNeeded();
   assert.ok(Math.abs((await page.locator('.od-address-row').boundingBox()).y)<2);
   await page.locator('#ptOrderNav').click();
   await page.locator('#od-search').waitFor({state:'visible'});
 }else await page.locator('#od-cancel').click();
 await page.locator('#od-details').waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>testRow.gate_code),'1234');
 await page.locator('[data-order]').first().click();assert.equal(await page.locator('#od-notes').inputValue(),'Final');assert.deepEqual(await page.evaluate(()=>Object.keys(writes[0])),['notes']);
 await page.locator('#od-contact-0-phone1').fill('5551234567');await page.locator('#od-contact-0-phone1').press('Tab');
 if(!mobile){
  await page.locator('.od-initial-text-sent').first().check();
  await page.waitForFunction(()=>testRow.points_of_contact?.[0]?.phone1.initialTextSent===true);
  assert.equal(await page.evaluate(()=>testRow.points_of_contact[0].phone1.attempts.length),3);
  await page.getByRole('button',{name:'5551234567',exact:true}).click();
  assert.equal(await page.locator('#od-text-number').getAttribute('data-initial-sent'),'true');
  assert.equal(await page.locator('#od-manual-text').getAttribute('href'),'sms:5551234567');
  assert.equal(await page.locator('#od-manual-text').isVisible(),true);
  await page.locator('#od-phone-cancel').click();
 }
 await page.getByRole('button',{name:/POC 1 Phone 1 attempt 1:/}).click();await page.locator('#od-attempt-text').click();
 await page.waitForFunction(()=>testRow.points_of_contact?.[0]?.phone1.attemptTypes[0]==='Text');
 await page.evaluate(()=>{testRow.updated_at='other-device';testRow.notes='Other device note'});
 await page.locator('#od-notes').fill('Conflicting edit');
 await page.locator('#od-appointment').fill('2026-12-29T09:30');
 await page.evaluate(async()=>{
   Object.assign(testRow,{appointment:'2026-12-28T11:00:00Z',appointment_window:false});
   await pollCalendar();
 });
 assert.equal(await page.locator('#od-appointment').inputValue(),'2026-12-29T09:30');
 assert.match(await appt.textContent(),/Appt Mon.*12\/28.*6:00/);
 await page.locator('#od-retry-save').waitFor({timeout:5000});
 assert.equal(await page.evaluate(()=>testRow.appointment),'2026-12-28T11:00:00Z');
 assert.equal(await page.evaluate(()=>testRow.notes),'Other device note');
 page.once('dialog',dialog=>dialog.accept());await page.locator('#od-cancel').click();await page.locator('#od-details').waitFor({state:'hidden'});
 await page.locator('#od-new').click();await page.locator('#od-save').waitFor({state:'visible'});await page.locator('#od-address').fill('New address');
 await page.locator('#od-kind').selectOption('Marketing Photos');await page.locator('#od-client').selectOption('Client');await page.locator('#od-due').fill('2026-11-13');await page.waitForTimeout(950);
 assert.equal(await page.evaluate(()=>inserts.length),0);
 assert.equal(await page.locator('#od-vacant').isChecked(),false);await page.locator('#od-velocity').check();
 await page.locator('#od-appointment').fill(mobile?'2027-07-12T10:00':'2026-12-28T10:00');
 await page.locator('#od-appointment-end').fill('11:00');
 await page.locator('#od-save').click();await page.waitForFunction(()=>inserts.length===1);
 assert.deepEqual(await page.evaluate(()=>[inserts[0].appointment,inserts[0].appointment_minutes]),[mobile?'2027-07-12T14:00:00.000Z':'2026-12-28T15:00:00.000Z',60]);
 assert.deepEqual(await page.evaluate(()=>[inserts[0].vacant,inserts[0].velocity]),[false,true]);
 assert.deepEqual(errors,[]);await page.close();
}
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});try{await scenario(browser,false);await scenario(browser,true);console.log('PASS: desktop and Field App appointment refresh, conflict protection, autosave, rapid edits, immediate Close, and manual new order creation');}finally{await browser.close();}})().catch(err=>{console.error(err);process.exitCode=1});
