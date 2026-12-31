// Order-dashboard controls. Values come from the shared queue, never local storage.
const catalog = [
  ['stewart','Stewart photos','Upload and label subject photos for approved HomeSteps and IBPO with MIT orders. Save and verify the gallery only.','Laptop01'],
  ['folders','Order folders','Create or locate the OneDrive folder for an order.','OneDrive'],
  ['exports','Completed photos','Copy completed PT photo sets to the order folder.','OneDrive'],
  ['maps','Inspection addresses','Sync the Inspections list through the enabled Edge extension.','Google Maps'],
  ['outlook','Appointments','Sync appointment changes in both directions.','Outlook'],
  ['invoices','Invoice tracking','Save queued invoice entries without emailing clients.','QuickBooks'],
  ['letters','Engagement letters','Attach matching letters to saved invoices without sending them.','QuickBooks']
];
const date = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const format = value=>value && Number.isFinite(Date.parse(value)) ? date.format(new Date(value)) : '';

export function openAutomations(panel,db,account) {
  if (!panel.isConnected || panel.querySelector('#od-automations-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'od-automations-dialog';
  dialog.setAttribute('aria-labelledby','od-automations-title');
  dialog.innerHTML = `
    <div class="oa-top"><div><small>ORDER MANAGEMENT</small><h2 id="od-automations-title">Automations</h2></div>
      <button type="button" data-close>Close</button></div>
    <p class="oa-help">Controls apply to the shared dashboard. Turning a job off pauses new work. Work already in progress can finish.</p>
    <div class="oa-bar"><strong data-count>Checking settings</strong><button type="button" data-refresh>Refresh</button></div>
    <p class="oa-message" role="status"></p><div data-rows></div>`;
  const find=selector=>dialog.querySelector(selector);
  const message=find('[role=status]'),refresh=find('[data-refresh]'),count=find('[data-count]');
  const cards=new Map();
  let busy=false,loaded=false,confirming=null,request=0,refreshing=false;
  for (const [code,title,description,provider] of catalog) {
    const card=document.createElement('div');
    card.className='oa-card';
    card.dataset.automation=code;
    card.innerHTML=`<div class="oa-info"><small></small><h3></h3><p></p><div class="oa-detail" id="oa-${code}-status"></div></div>
      <button type="button" class="oa-switch" role="switch" aria-describedby="oa-${code}-status" aria-checked="false" disabled hidden></button>
      <div class="oa-confirm" hidden><p></p><button type="button" data-yes>Turn on</button> <button type="button" data-no>Cancel</button></div>`;
    card.querySelector('small').textContent=provider;
    card.querySelector('h3').textContent=title;
    card.querySelector('p').textContent=description;
    const toggle=card.querySelector('.oa-switch'),detail=card.querySelector('.oa-detail');
    toggle.setAttribute('aria-label',title);
    detail.textContent='Checking status';
    const confirm=card.querySelector('.oa-confirm');
    const item={code,title,toggle,detail,confirm,description,summary:card.querySelector('.oa-info p')};
    cards.set(code,item);
    toggle.onclick=()=>{
      if (busy || !loaded || confirming) return;
      if (item.row.enabled) return load(item,false);
      request++;
      confirming=item;
      confirm.querySelector('p').textContent=code==='stewart'
        ? item.row.automatic
          ? 'Watch future PT Photos completions? Laptop01 will match open Stewart Interior BPOs to unique, unheld HomeSteps or IBPO with MIT cases, upload and label subject photos, answer No for repairs or documented improvements, then save and verify. Reports stay unsubmitted. This choice survives restart.'
          : item.row.standby
          ? 'Turn on standby with no approved orders? No orders or photos will be accessed. Approving a list on Laptop01 will reset this switch to Off.'
          : 'Watch '+item.row.slots+' approved '+(item.row.slots===1?'order':'orders')+' on Laptop01? Newly completed sets will upload automatically. Repair and documented improvement answers will be No. Reports stay unsubmitted.'
        : 'Turn on '+title+'? Pending work may resume immediately.';
      confirm.hidden=false;
      lock();
      confirm.querySelector('[data-no]').focus();
    };
    card.querySelector('[data-no]').onclick=()=>{
      confirming=null;
      confirm.hidden=true;
      lock();
      toggle.focus();
    };
    card.querySelector('[data-yes]').onclick=()=>{
      if (confirming!==item || busy) return;
      confirming=null;
      confirm.hidden=true;
      load(item,true);
    };
    find('[data-rows]').append(card);
  }
  function lock() {
    refresh.disabled=busy || !!confirming;
    for (const item of cards.values()) item.toggle.disabled=busy || !!confirming || !loaded ||
      (item.code==='stewart' && !item.row?.connected && !item.row?.standby &&
       !(item.row?.automatic && (item.row.online || item.row.enabled)));
  }
  function render(rows) {
    if (!Array.isArray(rows) || rows.length!==cards.size || new Set(rows.map(row=>row.code)).size!==cards.size ||
        rows.some(row=>!cards.has(row.code) || typeof row.enabled!=='boolean' || !Number.isSafeInteger(row.revision) ||
          (row.code==='stewart' && (typeof row.connected!=='boolean' ||
            (row.automatic && (row.automatic!==true || row.connected || row.standby || typeof row.online!=='boolean' ||
              ![row.slots,row.verified,row.review].every(n=>Number.isSafeInteger(n) && n>=0) ||
              row.verified+row.review>row.slots)) ||
            (row.standby && (row.standby!==true || row.connected || row.slots!==0 || row.verified!==0 || row.review!==0)) ||
            (row.connected && (!Number.isInteger(row.slots) || row.slots<1 || row.slots>40)))))) throw Error();
    for (const row of rows) {
      const item=cards.get(row.code);
      item.row=row;
      item.toggle.hidden=false;
      item.toggle.setAttribute('aria-checked',String(row.enabled));
      item.toggle.textContent=row.enabled?'On':'Off';
      const details=[];
      if (row.code==='stewart') {
        item.summary.textContent=item.description;
        if (row.automatic) {
          item.summary.textContent='Automatically match new PT Photos completions to unique, unheld HomeSteps and IBPO with MIT cases. Save and verify the gallery only.';
          const state=!row.online?'Laptop01 offline':!row.enabled?'Paused':row.phase==='auto-check'?'Check Laptop01':
            row.phase==='auto-watch'?'Watching':'Connecting';
          details.push(state+' · Automatic matching · '+row.verified+' verified · '+row.review+' to review this session');
          if (!row.online && row.enabled) details.push('Resumes at sign-in. Completions while offline need review.');
        } else if (row.standby) details.push((row.enabled?'Connected · Waiting for orders':'Connected')+
          ' · 0 approved orders. Approve a list on Laptop01 before any uploads.');
        else if (!row.connected) details.push('Offline. Connect the Laptop01 dashboard listener. Separate console runs use their own controls.');
        else {
          const state=row.phase==='check'?'Check PT sign-in':row.enabled ?
            (row.phase==='watching'?'Watching':'Starting') : row.phase==='watching'?'Pausing':'Ready';
          details.push(state+' · '+row.slots+' approved · '+row.verified+' verified · '+row.review+' to review');
        }
      }
      details.push(format(row.checked)?'Last check '+format(row.checked):'No check recorded');
      item.detail.textContent=details.join(' · ');
    }
    count.textContent=rows.filter(row=>row.enabled).length+' of '+cards.size+' turned on';
  }
  const active=()=>dialog.open && panel.isConnected;
  async function load(item,enabled,background=false) {
    if (!active() || busy || confirming || (background && refreshing)) return;
    const token=++request;
    if (background) refreshing=true;
    else { busy=true;lock(); }
    if (item) message.textContent='Saving '+item.title+'…';
    try {
      const {data:auth,error:authError}=await db.auth.getSession();
      if (!active() || request!==token) return;
      if (authError || auth?.session?.user?.id!==account) throw Error();
      const {data,error}=item ? await db.rpc('set_dashboard_automation',{
        p_code:item.code,p_enabled:enabled,p_revision:item.row.revision
      }) : await db.rpc('dashboard_automations');
      if (!active() || request!==token) return;
      if (error || (item && !data?.some(row=>row.code===item.code && row.enabled===enabled))) throw Error();
      render(data);
      loaded=true;
      message.textContent=item ? item.title+' turned '+(enabled?'on.':'off.') : '';
    } catch {
      if (!active() || request!==token) return;
      loaded=false;
      count.textContent='Status unavailable';
      message.textContent=item?'Could not confirm the change. Refresh to check the current setting.':
        'Could not load the shared settings. Check your connection and refresh.';
      for (const card of cards.values()) {
        card.toggle.hidden=true;
        card.detail.textContent='Status unavailable';
      }
    } finally {
      if (background) refreshing=false;
      else busy=false;
      if (request===token) lock();
      if (active() && item) (item.toggle.disabled?refresh:item.toggle).focus();
    }
  }
  panel.append(dialog);
  find('[data-close]').onclick=()=>dialog.close();
  refresh.onclick=()=>load();
  const timer=setInterval(()=>{if (!document.hidden) load(null,null,true);},30000);
  dialog.onclose=()=>{clearInterval(timer);dialog.remove();};
  dialog.showModal();
  load();
}
