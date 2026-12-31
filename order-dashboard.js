// The two enrolled sign-ins share one order list and the realty account's field photo library.
(() => {
  const kinds = ['Int BPO','Ext BPO','Int PCR','Ext PCR','PDCR','Desktop BPO','Marketing Photos','Inspection Photos'];
  const kindLabels = new Map([['Int BPO','Interior BPO'],['Ext BPO','Exterior BPO'],['PDCR','Data Collection Report']]);
  const kindLabel = kind => kindLabels.get(kind) ?? kind;
  const fieldApp=window.PropertyThesisFieldApp;
  const autoLand = fieldApp ? fieldApp.startOnDashboard : ((!location.search && !location.hash) || new URLSearchParams(location.search).get('orders')==='1');
  let db, account, membership, panel, menu, generation=0, request=0, landing=autoLand, currentList='open', orders=[], clients=[];
  let selectedList='', namedLists=[];
  const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text||''});
  const field=id=>panel.querySelector('#od-'+id);
  const dateLabel=value=>fieldApp ? value.slice(5,7)+'/'+value.slice(8,10)+'/'+value.slice(2,4) : new Date(value+'T12:00:00').toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'});
  // The visit is in Florida even when the device is elsewhere. Keep transport in UTC.
  const visitZone='America/New_York';
  const visitParts=new Intl.DateTimeFormat('en-US',{timeZone:visitZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function easternInput(date){
    const p=Object.fromEntries(visitParts.formatToParts(date).map(({type,value})=>[type,value]));
    return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
  }
  function visitInstant(value,prior){
    // Preserve the exact Outlook instant, including the second occurrence of a repeated hour.
    if(prior && easternInput(prior)===value)return prior;
    const wall=Date.parse(value+'Z');
    if(!Number.isFinite(wall))throw Error('Enter a valid Eastern appointment time.');
    // Sample both sides of a possible DST transition and verify the resulting wall clock.
    const matches=new Set();
    for(const hours of [-12,12]){
      const probe=wall+hours*3600000;
      const candidate=wall+probe-Date.parse(easternInput(probe)+'Z');
      if(easternInput(candidate)===value)matches.add(candidate);
    }
    if(!matches.size)throw Error('This Eastern time does not exist during the daylight saving change. Choose another time.');
    if(matches.size>1)throw Error('This Eastern time occurs twice when clocks change. Choose an unambiguous time.');
    return new Date([...matches][0]);
  }
  const appointmentLabel=new Intl.DateTimeFormat('en-US',{timeZone:visitZone,weekday:'short',month:'2-digit',day:'2-digit',hour:'numeric',minute:'2-digit',hour12:true});
  const endTimeLabel=new Intl.DateTimeFormat('en-US',{timeZone:visitZone,hour:'numeric',minute:'2-digit'});
  function appointmentEnd(order){
    return new Date(new Date(order.appointment).getTime()+order.appointment_minutes*60000);
  }
  function syncEndTimeField(){
    const hasStart=Boolean(field('appointment').value);
    field('appointment-end-label').hidden=!hasStart;
    if(!hasStart)field('appointment-end').value='';
    field('appointment-end-label').parentElement.classList.toggle('od-has-range',hasStart);
  }
  function appointmentChanges(original){
    const startValue=field('appointment').value;
    const endValue=field('appointment-end').value;
    const prior=original?.appointment ? new Date(original.appointment) : null;
    const start=startValue ? visitInstant(startValue,prior) : null;
    let minutes=original?.appointment && !original.appointment_window && start ? original.appointment_minutes : 60;
    if(start && endValue){
      const priorEnd=prior && original.appointment_window ? appointmentEnd(original) : null;
      const end=start===prior && priorEnd && easternInput(priorEnd).slice(11)===endValue
        ? priorEnd : visitInstant(startValue.slice(0,10)+'T'+endValue,priorEnd);
      minutes=(end-start)/60000;
      if(!Number.isInteger(minutes) || minutes<=0)throw Error('Choose an end time later than the start time on the same day.');
    }
    return {appointment:start?.toISOString() || null,appointment_minutes:minutes,appointment_window:Boolean(start && endValue)};
  }
  function hide(){panel?.querySelector('#od-automations-dialog')?.close();stopInvoiceWatch();document.body.classList.remove('pt-orders-open');menu?.removeAttribute('aria-current');if(fieldApp){menu?.setAttribute('aria-pressed','false');document.getElementById('fieldPhotos').setAttribute('aria-pressed','true');}}
  function open(){
    if(!membership||!panel || (fieldApp && !fieldApp.canShowDashboard()))return;
    if(fieldApp){menu.setAttribute('aria-pressed','true');document.getElementById('fieldPhotos').setAttribute('aria-pressed','false');}
    document.body.classList.add('pt-orders-open');menu.setAttribute('aria-current','page');window.AppNavigationToolbar?.refresh();load();
    if(editing && !field('details').hidden)showOrderInvoice(editing.id);
    fieldApp?.recordView();
  }
  let openDates=[], midnightTimer;
  const orderDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
  function dueStatus(order,today){
    if(order.complete || !order.due)return 'none';
    if(order.due===today)return 'today';
    return order.due<today?'overdue':'future';
  }
  function displayCounts(){
    clearTimeout(midnightTimer);
    if(!panel || !membership)return;
    const now=new Date();
    const today=orderDay.format(now);
    const total=openDates.length;
    field('total').textContent=total+' open '+(total===1?'order':'orders');
    field('today').textContent=openDates.filter(date=>date===today).length+' due today';
    field('overdue').textContent=openDates.filter(date=>date && date<today).length+' overdue';
    midnightTimer=setTimeout(()=>{
      displayCounts();
      if(panel && membership && today!==orderDay.format(new Date()))render();
    },60000-now.getSeconds()*1000-now.getMilliseconds());
  }
  async function fetchOrders(list,columns){
    const rows=[];
    for(let offset=0;;offset+=500){
      const {data,error}=await db.from('field_orders').select(columns).eq('complete',list==='completed').eq('on_hold',list==='hold').order('due').order('id').range(offset,offset+499);
      if(error)throw error;
      rows.push(...data);
      if(data.length<500)return rows;
    }
  }
  const pageSize=100;
  let page=0, searchTimer;
  function searchText(){return field('search').value.trim();}
  async function orderPage(term){
    let query=term ? db.rpc('search_field_orders',{search_text:term}) :
      db.from('field_orders').select('*').eq('complete',currentList==='completed').eq('on_hold',currentList==='hold');
    if(!term && currentList==='open')query=selectedList?query.eq('list_name',selectedList):query.is('list_name',null);
    const offset=page*pageSize;
    const {data,error}=await query.order('due',{ascending:!term && currentList!=='completed',nullsFirst:false}).order('id').range(offset,offset+pageSize);
    if(error)throw error;
    return data;
  }
  async function linkedHistoryFolders(batch){
    const ids=batch.filter(order=>order.todo_title).map(order=>order.id);
    if(fieldApp || !ids.length)return new Set();
    const {data,error}=await db.rpc('linked_history_folders',{order_ids:ids});
    if(error)throw error;
    return new Set(data.map(row=>row.order_id));
  }
  async function orderPhotoSets(batch){
    const orderIds=batch.filter(order=>order.photo_id).map(order=>order.id);
    if(!orderIds.length)return new Map();
    const {data,error}=await db.rpc('order_photo_set_status',{order_ids:orderIds});
    if(error)throw error;
    return new Map(data.map(set=>[set.order_id,set]));
  }
  let mapsIssues=new Map(),mapsPending=new Set();
  const mapsAddressKey=address=>address.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  function openMapsIssue(issue){
    if(!issue)return;
    const dialog=field('maps-dialog'), input=field('maps-address'), message=field('maps-message');
    const submit=field('maps-retry'), cancel=field('maps-close');
    field('maps-reason').textContent='Could not '+(issue.wanted?'add the address to':'remove the address from')+
      ' Inspections. '+issue.reason;
    input.value=issue.maps_address || issue.address;
    submit.disabled=cancel.disabled=false;
    message.textContent='';
    dialog.oncancel=event=>{if(cancel.disabled)event.preventDefault();};
    cancel.onclick=()=>dialog.close();
    field('maps-form').onsubmit=async event=>{
      event.preventDefault();
      submit.disabled=cancel.disabled=true;
      message.textContent='Queuing retry...';
      try{
        const {error}=await db.rpc('retry_inspection_address',{
          original_address:issue.address,previous_lookup:issue.maps_address || issue.address,
          expected_wanted:issue.wanted,expected_reason:issue.reason,corrected_address:input.value.trim()
        });
        if(error)throw error;
        if(!dialog.isConnected)return;
        // Keep the acknowledgement in the dialog across list refreshes.
        message.textContent='Retry queued. Your Edge work extension will check Google Maps.';
        cancel.textContent='Close';
        input.readOnly=true;
        await showMapsIssues(generation,request);
      }catch(error){
        message.textContent=error.message || 'Could not queue the retry.';
        submit.disabled=false;
      }finally{cancel.disabled=false;}
    };
    input.readOnly=false;
    cancel.textContent='Cancel';
    dialog.showModal();
  }
  async function showMapsIssues(version,current){
    const result=await db.rpc('inspection_sync_status');
    if(version!==generation || current!==request || !panel)return;
    const box=field('maps-issues');
    if(result.error){
      box.hidden=false;
      box.textContent='Google Maps sync status is unavailable. Refresh the dashboard to check again.';
      return;
    }
    const issues=(result.data || []).filter(item=>item.status==='issue');
    mapsIssues=new Map(issues.map(issue=>[mapsAddressKey(issue.address),issue]));
    mapsPending=new Set((result.data || []).filter(item=>item.status==='pending').map(item=>mapsAddressKey(item.address)));
    for(const pending of field('list').querySelectorAll('[data-maps-pending]'))pending.hidden=!mapsPending.has(pending.dataset.mapsPending);
    for(const flag of field('list').querySelectorAll('[data-maps-address]')){
      flag.hidden=!mapsIssues.has(flag.dataset.mapsAddress);
    }
    box.replaceChildren();
    box.hidden=!issues.length;
    if(box.hidden)return;
    box.append(el('strong','Google Maps needs attention'));
    for(const issue of issues){
      const row=el('p'), action=issue.wanted?'add':'remove';
      row.append(el('span',issue.address+' - Could not confirm '+(issue.wanted?'addition to':'removal from')+' Inspections. '+issue.reason+' '));
      const link=el('a','Open Inspections');
      const url=new URL(issue.list_url);
      if(url.origin==='https://www.google.com' && url.pathname.startsWith('/maps/')){
        link.href=url.href;link.target='_blank';link.rel='noopener';row.append(link,' ');
      }
      const done=el('button',action==='add'?'I added it manually':'I removed it manually');
      done.type='button';
      done.onclick=async()=>{
        done.disabled=true;
        const saved=await db.rpc('confirm_manual_inspection',{fixed_address:issue.address,expected_wanted:issue.wanted,expected_reason:issue.reason});
        if(version!==generation || !panel)return;
        if(!saved.data || saved.error)field('status').textContent='The sync status changed or a retry is running. Refresh to check again.';
        await showMapsIssues(generation,request);
      };
      const retry=el('button','Address Issue');
      retry.type='button';
      retry.onclick=()=>openMapsIssue(issue);
      row.append(retry,' ',done);box.append(row);
    }
  }
  async function load(){
    const current=++request, version=generation;
    showMapsIssues(version,current).catch(()=>{});
    try{
      const term=searchText();
      const [batch,openRows,held,completed]=await Promise.all([
        orderPage(term),fetchOrders('open','due'),
        db.from('field_orders').select('id',{count:'exact',head:true}).eq('complete',false).eq('on_hold',true),
        db.from('field_orders').select('id',{count:'exact',head:true}).eq('complete',true)
      ]);
      if(held?.error)throw held.error;
      if(completed.error)throw completed.error;
      const [result,lists,photoSets,historyFolders,drafts]=await Promise.all([
        db.from('order_clients').select('name,listed,monthly_bpo').order('name'),
        db.from('order_lists').select('name').order('name'),
        orderPhotoSets(batch),linkedHistoryFolders(batch),
        !fieldApp && batch.length ? db.from('order_bpo_drafts').select('order_id,report_id').in('order_id',batch.map(o=>o.id)) : {data:[]}
      ]);
      if(drafts.error)throw drafts.error;
      const draftIds=new Map(drafts.data.map(d=>[d.order_id,d.report_id]));
      if(lists.error)throw lists.error;
      if(result.error)throw result.error;
      if(current!==request||version!==generation)return;
      namedLists=lists.data.map(list=>list.name);
      syncListField(field('destination').value);
      if(selectedList && !namedLists.includes(selectedList)){
        selectedList='';page=0;await load();return;
      }
      const managing=currentList==='open' && Boolean(selectedList) && !term;
      field('rename-list').hidden=!managing;
      field('delete-list').hidden=!managing;
      field('main-open').hidden=namedLists.length>0;
      field('picker').hidden=namedLists.length===0;
      const picker=field('open');
      const placeholder=new Option('Open orders','');
      placeholder.disabled=true;placeholder.hidden=true;
      picker.replaceChildren(placeholder,new Option('Open orders',''),...namedLists.map(name=>new Option(name,name)));
      picker.selectedIndex=currentList==='open' && !term?namedLists.indexOf(selectedList)+2:0;
      field('new').textContent=currentList==='open' && selectedList?'New task':'New order';
      openDates=openRows.map(order=>order.due);
      field('hold').textContent='On Hold ('+held.count+')';
      const completedTotal=field('completed-total');
      completedTotal.hidden=!!fieldApp || currentList!=='completed' || !!term;
      if(!completedTotal.hidden)completedTotal.textContent=completed.count.toLocaleString()+' completed '+(completed.count===1?'order':'orders');
      displayCounts();
      field('prev').hidden=page===0;
      field('next').hidden=batch.length<=pageSize;
      orders=batch.slice(0,pageSize);
      for(const order of orders){
        order.bpoId=draftIds.get(order.id);
        order.linkedHistoryFolder=historyFolders.has(order.id);
        const set=photoSets.get(order.id);
        order.photosFinished=Boolean(set?.finished);
        order.hasActivePhotoSet=Boolean(account===membership?.photo_owner && set?.active);
      }
      clients=result.data;
      if(field('details').hidden) populateClients();
      render();field('status').textContent='';
    }catch(e){if(version===generation&&current===request)field('status').textContent=e.message;}
  }
  function fieldPhotoButton(order,label){
    const button=el('button',label);
    button.type='button';
    button.setAttribute('aria-label',label+' for '+order.address);
    button.onclick=async()=>{if(!await canLeave())return;hide();fieldApp.openSet(order.photo_id);};
    return button;
  }
  function render(){
    field('toggle-hold').hidden=!editing || editing.complete || field('details').hidden;
    field('toggle-hold').textContent=editing?.on_hold?'Return to open orders':'Put on hold';
    field('list').replaceChildren();
    field('main-open').setAttribute('aria-pressed',String(currentList==='open' && !searchText()));
    field('open').dataset.active=String(currentList==='open' && !searchText());
    for(const list of ['hold','completed']){
      field(list).setAttribute('aria-pressed',String(!searchText() && list===currentList));
    }
    const today=orderDay.format(new Date());
    for(const [index,o] of orders.entries()){
      const row=el('article'), check=el('input'), title=el('button'), due=el('time',o.due?'Due '+dateLabel(o.due):'No due date');
      if(index>0 && (orders[index-1].due || '')!==(o.due || ''))row.classList.add('od-new-due-day');
      row.dataset.dueStatus=dueStatus(o,today);
      check.type='checkbox';
      check.checked=o.complete;
      check.setAttribute('aria-label','Completed � '+o.address);
      check.onchange=async()=>{
        if(!await canLeave()){check.checked=o.complete;return;}
        check.disabled=true;
        try{await update(editing?.id===o.id?editing:o,{complete:check.checked,on_hold:false});closeDetails();await load();}
        catch(e){check.checked=o.complete;check.disabled=false;field('status').textContent=e.message;}
      };
      title.dataset.order=o.id;
      title.setAttribute('aria-current',String(!field('details').hidden && editing?.id===o.id));
      title.onclick=()=>edit(o);
      if(o.due)due.dateTime=o.due;
      const summary=el('span');
      summary.className='od-summary';
      const address=el('strong',o.address);
      address.title=o.address;
      const metadata=el('small'),clientInfo=[kindLabel(o.kind),o.client].filter(Boolean).join(' · ');
      metadata.className='od-order-metadata';
      if(clientInfo)metadata.append(el('span',clientInfo));
      for(const [checked,label] of [[o.vacant,'Vacant'],[o.velocity,'Velocity'],[o.missing_loe,'Missing LOE']]){
        if(checked){const flag=el('b',label);flag.className='od-order-flag';metadata.append(flag);}
      }
      summary.append(address,metadata);
      const schedule=el('span');
      schedule.className='od-schedule';
      const dueActions=el('span');
      dueActions.className='od-due-actions';
      dueActions.append(due);
      schedule.append(dueActions);
      const propertyOrder=o.address?.trim() && !o.list_name && !o.former_list_task;
      const fieldOrder=fieldApp && propertyOrder;
      const actions=fieldOrder && !o.photosFinished?el('span'):null;
      if(actions){
        actions.className='od-field-actions';
        if(!o.velocity)actions.append(directionsLink(o.address));
      }
      const desktopFolder=!fieldApp && hasOrderFolder(o);
      const desktopPhotos=!fieldApp && o.photo_id && account===membership.photo_owner;
      const desktopDirections=!fieldApp && propertyOrder;
      const desktopActions=desktopFolder || desktopDirections || desktopPhotos;
      if(o.appointment && !o.photosFinished){
        const appointment=el('time','Appt '+appointmentLabel.format(new Date(o.appointment))+(o.appointment_window?' \u2013 '+endTimeLabel.format(appointmentEnd(o)):'')+' ET');
        appointment.className='od-order-appointment';
        appointment.dateTime=o.appointment;
        schedule.append(appointment);
      }
      if(searchText())dueActions.append(el('small',o.complete?'Completed':o.on_hold?'On Hold':'Open'));
      title.append(summary);
      if(fieldOrder)row.classList.add('od-field-order');
      else if(!desktopActions)title.append(schedule);
      if(o.appointment_needed && !o.appointment && !o.photosFinished){
        const reminder=el('span','Appt Needed');
        reminder.className='od-appointment-warning';
        schedule.append(reminder);
      }
      if(desktopActions){
        const info=el('div');
        info.className='od-desktop-order-info';
        const links=el('span');
        links.className='od-order-links';
        if(desktopFolder && /^(RRReview|RRR)$/i.test((o.client||'').trim()) &&
           ['Int BPO','Ext BPO','Desktop BPO'].includes(o.kind))links.append(createRrrButton(o));
        if(desktopFolder)links.append(rowFolderButton(o));
        if(desktopDirections)links.append(directionsLink(o.address));
        if(desktopPhotos)links.append(desktopPhotoLink(o,'Photos'));
        info.style.setProperty('--order-link-count',links.childElementCount);
        info.append(title,links,schedule);
        row.append(check,info);
      }else row.append(check,title);
      if(fieldApp && o.needs_photos && o.hasActivePhotoSet){
        const button=fieldPhotoButton(o,'Photos');
        button.className='od-row-photos';
        (actions || row).append(button);
      }
      if(fieldOrder)row.append(schedule);
      if(actions?.childElementCount)row.append(actions);
      if(o.address && !o.list_name && !o.former_list_task){
        const flag=el('button','Address Issue');
        flag.type='button';
        flag.className='od-address-issue';
        flag.dataset.mapsAddress=mapsAddressKey(o.address);
        flag.hidden=!mapsIssues.has(flag.dataset.mapsAddress);
        flag.onclick=()=>openMapsIssue(mapsIssues.get(flag.dataset.mapsAddress));
        const pending=el('span','Google Maps Pending');
        pending.className='od-address-issue od-maps-pending';
        pending.dataset.mapsPending=mapsAddressKey(o.address);
        pending.hidden=!mapsPending.has(pending.dataset.mapsPending);
        row.append(flag,pending);
      }
      field('list').append(row);
    }
    if(!orders.length)field('list').append(el('p',searchText()?'No matching orders.':{open:'No open orders.',hold:'No orders on hold.',completed:'No completed orders.'}[currentList]));
  }
  async function update(o,changes){
    const {data,error}=await db.from('field_orders').update(changes).eq('id',o.id).eq('updated_at',o.updated_at).select('*').maybeSingle();
    if(error)throw error;if(!data)throw Error('This order changed on another device. Close the editor and refresh the dashboard.');
    return data;
  }
  let editing, draftId, photosOverridden;
  let dirty=false;
  let autosaveTimer,saveInFlight=null,editRevision=0,baseline=null;
  function markChanged(){
    dirty=true;
    if(!editing)return;
    editRevision++;
    field('autosave-status').textContent='Unsaved changes';
    field('retry-save').hidden=true;
    clearTimeout(autosaveTimer);
    autosaveTimer=setTimeout(flushExisting,650);
  }
  async function flushExisting(){
    clearTimeout(autosaveTimer);
    if(saveInFlight)return saveInFlight;
    if(!editing || !dirty)return true;
    const version=generation,orderId=editing.id;
    saveInFlight=(async()=>{
      try{
        while(dirty && generation===version && editing?.id===orderId){
          const revision=editRevision;
          const changes=orderValues(editing);
          if(!changes.address)throw Error('Enter the property address.');
          const patch=Object.fromEntries(Object.entries(changes).filter(([key,value])=>
            JSON.stringify(value)!==JSON.stringify(baseline[key])));
          if(Object.keys(patch).length){
            if(!field('form').checkValidity()){
              const invalid=field('form').querySelector(':invalid');
              throw Error(invalid?.validationMessage || 'Check the highlighted field.');
            }
            field('autosave-status').textContent='Saving...';
            const saved=await update(editing,patch);
            if(generation!==version || editing?.id!==orderId)return false;
            editing=saved;
            const row=orders.find(order=>order.id===saved.id);
            if(row)Object.assign(row,saved);
          }
          baseline=changes;
          dirty=revision!==editRevision;
        }
        if(version!==generation || editing?.id!==orderId)return false;
        field('autosave-status').textContent='Saved';
        field('error').textContent='';
        field('retry-save').hidden=true;
        load();
        return true;
      }catch(error){
        if(version===generation && editing?.id===orderId){
          field('autosave-status').textContent='Changes not saved';
          field('error').textContent=error.message;
          field('retry-save').hidden=false;
        }
        return false;
      }
    })();
    try{return await saveInFlight;}finally{saveInFlight=null;}
  }
  async function canLeave(){
    if(field('save').disabled)return false;
    if(field('details').hidden || !dirty)return true;
    if(editing && await flushExisting())return true;
    if(!window.confirm('Discard your unsaved order changes?'))return false;
    clearTimeout(autosaveTimer);
    dirty=false;
    return true;
  }
  async function qbo(action,values={}){
    const {data,error}=await db.functions.invoke('qbo',{body:{action,...values}});
    if(error){
      const details=await error.context?.json?.().catch(()=>null);
      throw Error(details?.error || 'QuickBooks could not complete the request. Please try again.');
    }
    return data;
  }
  function existingInvoicePicker(box,orderId,version){
    const client=editing?.client;
    if(!client)return;
    const button=el('button','Link existing invoice');
    button.type='button';box.append(' ',button);
    button.onclick=async()=>{
      const status=el('span','Loading invoices...');
      const select=el('select');select.setAttribute('aria-label','Existing QuickBooks invoice');
      select.add(new Option('Choose invoice',''));
      select.oninput=event=>event.stopPropagation();
      const more=el('button','Load older invoices'),save=el('button','Link invoice');
      more.type=save.type='button';more.hidden=true;save.disabled=true;
      const controls=el('div');controls.append(select,more,save);
      controls.hidden=true;button.replaceWith(status,controls);
      let next=1;
      async function list(){
        more.disabled=true;
        try{
          const page=await qbo('listOrderInvoices',{orderId,client,start:next});
          if(version!==invoiceVersion)return;
          for(const i of page.invoices){
            const label=[i.number?'#'+i.number:'Invoice ID '+i.id,i.date,'$'+Number(i.total).toFixed(2),i.description].filter(Boolean).join(' | ');
            select.add(new Option(label,i.id));
          }
          next=page.next;more.hidden=!next;controls.hidden=select.options.length===1 && !next;
          status.textContent=controls.hidden?'No QuickBooks invoices found for '+page.customer+'.':'Invoices for '+page.customer;
        }catch(err){status.textContent=err.message;more.hidden=false;controls.hidden=false;more.textContent='Retry invoice list';}
        finally{more.disabled=false;}
      }
      more.onclick=list;
      select.onchange=()=>{save.disabled=!select.value;};
      save.onclick=async()=>{
        if(!select.value || save.disabled)return;
        if(field('client').value!==client){status.textContent='Save the client change and reopen the order first.';return;}
        select.disabled=save.disabled=more.disabled=true;
        try{
          await qbo('linkOrderInvoice',{orderId,client,invoiceId:select.value});
          if(version===invoiceVersion)showOrderInvoice(orderId);
        }catch(err){status.textContent=err.message;select.disabled=save.disabled=more.disabled=false;}
      };
      await list();
    };
  }
  let invoiceTimer,invoiceVersion=0;
  function stopInvoiceWatch(){
    clearTimeout(invoiceTimer);
    ++invoiceVersion;
  }
  function showOrderInvoice(orderId){
    stopInvoiceWatch();
    const version=invoiceVersion,box=field('invoice');
    box.replaceChildren();
    field('invoice-group').hidden=!orderId;
    if(!orderId)return;
    async function refresh(){
      const {data,error}=await db.rpc('dashboard_order_invoice',{target_order:orderId}).maybeSingle();
      if(version!==invoiceVersion)return;
      box.replaceChildren();
      if(data?.invoice_id){
        const link=el('a',data.invoice_number?'#'+data.invoice_number:'Open invoice');
        link.href='https://qbo.intuit.com/app/invoice?txnId='+encodeURIComponent(data.invoice_id);
        link.target='_blank';link.rel='noopener';box.append(link);
      }else{
        box.append(error?'Unable to check invoice status':data?.pending?'Pending':'No linked invoice');
        if(!error && !data?.pending)existingInvoicePicker(box,orderId,version);
        if(error || data?.pending)invoiceTimer=setTimeout(refresh,error?30000:10000);
      }
    }
    refresh();
  }
  function closeDetails(){
    clearTimeout(autosaveTimer);
    stopInvoiceWatch();
    field('details').hidden=true;
    editing=null;
    dirty=false;
    render();fieldApp?.recordView();
  }
  function populateClients(savedName){
    field('client').replaceChildren(new Option('Choose client',''),...clients.filter(c=>c.listed!==false).map(c=>new Option(c.name,c.name)));
    if(savedName && !Array.from(field('client').options).some(option=>option.value===savedName)){
      const savedOption=new Option(savedName,savedName);
      savedOption.hidden=true;
      field('client').append(savedOption);
    }
  }
  const contactMethods=[['phone1','Phone 1','tel'],['phone2','Phone 2','tel'],['email','Email','email']];
  function phoneTarget(value){
    const parts=value.trim().match(/^(\+?[\d\s().-]+?)(?:\s*(?:ext\.?|x|#)\s*(\d+))?$/i);
    if(!parts)return null;
    const number=parts[1].replace(/[^\d+]/g,'');
    if(!/^\+?\d{3,15}$/.test(number))return null;
    return {dial:number+(parts[2]?';ext='+parts[2]:''),sms:number};
  }
  function phoneAttempt(check,description,index,savedType){
    const slot=el('span'),kind=el('button');
    slot.className='od-attempt-slot';kind.type='button';
    function display(type){
      check.dataset.method=type==='Call'||type==='Text'?type:'';
      kind.textContent=check.checked?(check.dataset.method || 'Set type'):String(index+1);
      kind.setAttribute('aria-label',description+': '+(check.dataset.method || 'choose call or text'));
      kind.title=kind.getAttribute('aria-label');
    }
    function choose(){
      const dialog=field('attempt-dialog');
      field('attempt-context').textContent=description;
      for(const type of ['Call','Text']){
        field('attempt-'+type.toLowerCase()).onclick=()=>{
          check.checked=true;display(type);markChanged();dialog.close();
        };
      }
      dialog.showModal();
    }
    kind.onclick=choose;
    check.onchange=()=>{
      if(check.checked){check.checked=false;choose();}
      else display('');
    };
    display(savedType);slot.append(kind,check);
    return slot;
  }
  function renderContacts(contacts=[]){
    const root=field('contacts');
    root.replaceChildren();
    for(let index=0;index<2;index++){
      const saved=contacts?.[index] || {},poc='POC '+(index+1);
      const group=el('fieldset'),name=el('input'),label=el('label',poc+' name');
      group.append(el('legend',poc));name.type='text';name.className='od-poc-name';
      name.value=saved.name || '';label.append(name);group.append(label);
      for(const [key,title,type] of contactMethods){
        const method=saved[key] || {},row=el('div'),entry=el('div'),input=el('input');
        row.className='od-contact-row';input.type=type;input.id='od-contact-'+index+'-'+key;
        input.value=method.value || '';input.setAttribute('aria-label',poc+' '+title);
        const caption=el('label',title);caption.htmlFor=input.id;
        const action=el(type==='tel'?'button':'a'),editValue=el('button','Edit');
        editValue.type='button';editValue.setAttribute('aria-label','Edit '+poc+' '+title);
        if(type==='tel')action.type='button';
        const initialSent=type==='tel'?el('input'):null;
        if(initialSent){
          initialSent.type='checkbox';initialSent.className='od-initial-text-sent';
          initialSent.checked=method.initialTextSent===true || method.attemptTypes?.some((t,n)=>t==='Text' && method.attempts?.[n])===true;
          initialSent.setAttribute('aria-label',poc+' '+title+' initial text sent');
        }
        function showValue(){
          const value=input.value.trim(),target=type==='tel'?phoneTarget(value):null;
          const usable=!!value && (type==='tel'?!!target:input.validity.valid);
          input.hidden=usable;action.hidden=editValue.hidden=!usable;action.textContent=value;
          if(type==='email' && usable)action.href='mailto:'+encodeURIComponent(value).replace('%40','@');
          if(type==='tel' && usable)action.onclick=()=>{
            field('phone-number').textContent=value;
            field('call-number').href='tel:'+target.dial;
            field('text-number').href='sms:'+target.sms;
            field('text-number').dataset.initialSent=String(initialSent.checked || Array.from(row.querySelectorAll('.od-contact-attempts input[type=checkbox]')).some(c=>c.checked && c.dataset.method==='Text'));
            field('manual-text').href='sms:'+target.sms;
            field('phone-dialog').showModal();
          };
        }
        editValue.onclick=()=>{action.hidden=editValue.hidden=true;input.hidden=false;input.focus();};
        let priorPhone=type==='tel'?phoneTarget(input.value)?.sms:null;
        input.onchange=()=>{if(initialSent){const next=phoneTarget(input.value)?.sms;if(next!==priorPhone)initialSent.checked=false;priorPhone=next;}showValue();};
        entry.append(caption,input,action,editValue);showValue();
        if(initialSent){const sentLabel=el('label','Initial text sent');sentLabel.hidden=!!fieldApp;sentLabel.prepend(initialSent);entry.append(sentLabel);}
        const attempts=el('fieldset');attempts.className='od-contact-attempts';attempts.append(el('legend','Attempts'));
        for(let n=0;n<3;n++){
          const check=el('input'),attempt=el('label',String(n+1));check.type='checkbox';
          check.checked=method.attempts?.[n]===true;
          const description=poc+' '+title+' attempt '+(n+1);
          check.setAttribute('aria-label',description);
          if(type==='tel')attempts.append(phoneAttempt(check,description,n,method.attemptTypes?.[n]));
          else{attempt.append(check);attempts.append(attempt);}
        }
        row.append(entry,attempts);group.append(row);
      }
      root.append(group);
    }
  }
  function readContacts(){
    return Array.from(field('contacts').children,group=>{
      const contact={name:group.querySelector('.od-poc-name').value.trim()};
      group.querySelectorAll('.od-contact-row').forEach((row,i)=>{
        const checks=Array.from(row.querySelectorAll('.od-contact-attempts input[type=checkbox]'));
        const method={value:row.querySelector('input').value.trim(),attempts:checks.map(check=>check.checked)};
        if(contactMethods[i][2]==='tel')method.attemptTypes=checks.map(check=>check.checked && check.dataset.method || null);
        if(contactMethods[i][2]==='tel')method.initialTextSent=row.querySelector('.od-initial-text-sent').checked;
        contact[contactMethods[i][0]]=method;
      });
      return contact;
    });
  }
  function updateOrderLink(){
    const input=field('order-link'),link=field('open-order-link'),value=input.value.trim();
    let href='';
    if(value && !/\s/.test(value)){
      try{
        const url=new URL(/^[a-z][a-z0-9+.-]*:/i.test(value)?value:'https://'+value);
        if(['http:','https:'].includes(url.protocol) && url.hostname.includes('.') && !url.username && !url.password)href=url.href;
      }catch{}
    }
    input.setCustomValidity(value && !href?'Enter a valid website address.':'');
    link.hidden=!href;
    if(href)link.href=href;else link.removeAttribute('href');
    return href || null;
  }
  function updatePhotoDefault(){
    if(editing || photosOverridden)return;
    const kind=field('kind').value;
    const nvmsInterior=kind==='Int PCR' && ['nvms','national vendor management services'].includes(field('client').value.toLowerCase());
    field('photos').checked=Boolean(kind) && kind!=='PDCR' && kind!=='Desktop BPO' && !nvmsInterior;
  }
  function monthlyBpo(){return clients.some(c=>c.name===field('client').value && c.monthly_bpo) && field('kind').value.endsWith('BPO');}
  function addInvoiceLine(){
    const row=el('fieldset');
    row.innerHTML='<legend>Additional invoice line</legend><label>Service<select required></select></label><label>Address or description<input required maxlength="500"></label><label>Fee ($)<input required type="number" min="0.01" step="0.01" max="9999999999.99"></label><label>Service date<input required type="date"></label><button type="button">Remove line</button>';
    const service=row.querySelector('select'), inputs=row.querySelectorAll('input');
    for(const name of kinds.filter(k=>!k.endsWith('Photos')))service.add(new Option(kindLabel(name),name));
    service.value=field('kind').value;
    inputs[2].value=monthlyBpo()?new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()):field('due').value;
    row.querySelector('button').onclick=()=>{row.remove();markChanged();};
    field('invoice-lines').append(row);markChanged();inputs[0].focus();
  }
  function setInvoiceOptions(expanded){
    const toggle=field('invoice-summary'),number=field('invoice-target').value.trim();
    toggle.setAttribute('aria-expanded',String(expanded));
    toggle.textContent=!expanded && number?'Invoice options (#'+number+')':'Invoice options';
    field('invoice-options').hidden=!expanded;
  }
  function updateRequirements(){
    const task=Boolean(field('destination').value || editing?.former_list_task);
    field('fee').required=!editing && !task && !['Marketing Photos','Inspection Photos'].includes(field('kind').value);
    field('billing').disabled=field('billing').hidden=!field('fee').required;
    field('invoice-summary').hidden=!field('fee').required;
    field('monthly').hidden=!monthlyBpo();
    field('address-label').textContent=task?'Task or property address':'Property address';
    for(const id of ['kind','client','due'])field(id).required=!task && !editing?.todo_title;
  }
  function hasOrderFolder(order){
    if(order?.todo_title)return order.linkedHistoryFolder;
    return order?.id && !order.list_name && !order.former_list_task &&
      ['Int BPO','Ext BPO','Desktop BPO','Int PCR','Ext PCR','PDCR'].includes(order.kind);
  }
  async function launchOrderFolder(orderId){
    const {data:ticket,error}=await db.rpc('issue_desktop_folder_ticket',{job_id:orderId});
    if(error || !ticket)throw Error('Unable to open folder.');
    window.location.assign('http://127.0.0.1:45273/open/'+encodeURIComponent(ticket));
  }
  function desktopPhotoLink(order,label){
    const link=el('a',label);
    link.href='/photos?set='+encodeURIComponent(order.photo_id);
    link.target='_blank';
    link.rel='noopener';
    link.setAttribute('aria-label',label+' for '+order.address);
    return link;
  }
  function directionsLink(address){
    const directions=el('a','Directions');
    const destination=encodeURIComponent(address.trim().replace(/\s+/g,' '));
    const route='//www.google.com/maps/dir/?api=1&destination='+destination+'&travelmode=driving';
    const webUrl='https:'+route;
    if(fieldApp && /Android/i.test(navigator.userAgent)){
      directions.href='intent:'+route+'#Intent;scheme=https;package=com.google.android.apps.maps;S.browser_fallback_url='+encodeURIComponent(webUrl)+';end';
    }else{
      directions.href=webUrl;
      directions.target='_blank';
      directions.rel='noopener noreferrer';
    }
    directions.className='od-directions';directions.setAttribute('aria-label','Driving directions to '+address);
    return directions;
  }
  async function setupFolders(){
    const say=message=>{field('status').textContent=message;};
    const popup=window.open('about:blank','_blank','width=650,height=420');
    if(!popup){say('Allow popups to start folder setup.');return;}
    let timer;
    const cleanup=()=>{clearTimeout(timer);window.removeEventListener('message',receive);};
    const receive=async event=>{
      if(event.source!==popup || event.origin!=='http://127.0.0.1:45273')return;
      if(event.data?.type==='setup-ready'){
        try{
          const {data,error}=await db.rpc('issue_bpo_setup_ticket');
          if(error)throw error;
          popup.postMessage({type:'setup-ticket',ticket:data},'http://127.0.0.1:45273');
        }catch(error){cleanup();popup.close();say(error.message);}
      }else if(event.data?.type==='setup-started'){
        cleanup();say('Folder setup started. Follow progress in the Setup Folders window.');
      }
    };
    window.addEventListener('message',receive);
    timer=setTimeout(()=>{cleanup();say('Folder setup could not connect. Use your work computer with the PropertyThesis folder helper running.');},60000);
    popup.location='http://127.0.0.1:45273/setup';
  }

  function readRrrSources(orderId){
    const origin='http://127.0.0.1:45273';
    const popup=window.open('about:blank','_blank','popup,width=520,height=200');
    if(!popup)return Promise.reject(Error('Allow the PropertyThesis import window and try again.'));
    return new Promise((resolve,reject)=>{
      let started=false;
      function finish(error,files){
        clearInterval(watch);
        clearTimeout(timeout);
        window.removeEventListener('message',receive);
        popup.close();
        if(error)reject(error);else resolve(files);
      }
      async function receive(event){
        if(event.source!==popup || event.origin!==origin)return;
        if(event.data?.type==='rrr-ready' && !started){
          started=true;
          try{
            const {data:ticket,error}=await db.rpc('issue_desktop_folder_ticket',{job_id:orderId});
            if(error || !ticket)throw Error('The property folder is unavailable.');
            popup.postMessage({type:'rrr-ticket',ticket},origin);
          }catch(error){finish(error);}
        }else if(event.data?.type==='rrr-result' && started){
          finish(event.data.error?Error(event.data.error):null,event.data.files);
        }
      }
      const watch=setInterval(()=>{if(popup.closed)finish(Error('The source import window was closed.'));},500);
      const timeout=setTimeout(()=>finish(Error('The OneDrive helper did not respond. Try again on the work PC.')),90000);
      window.addEventListener('message',receive);
      popup.location.href=origin+'/rrr-import';
    });
  }
  function createRrrButton(order){
    const button=el('button',order.bpoId?'Open BPO':'Create BPO');
    button.type='button';
    button.className='od-folder-button';
    button.onclick=async()=>{
      if(button.disabled)return;
      button.disabled=true;
      try{
        if(!await canLeave())return;
        if(order.bpoId){
          location.assign('/?bpo='+encodeURIComponent(order.bpoId));
          return;
        }
        field('status').textContent='Reading BPO sources from OneDrive...';
        const sources=await readRrrSources(order.id);
        const {data:draft,error}=await db.rpc('start_rrr_order_draft',{p_order:order.id}).single();
        if(error)throw error;
        order.bpoId=draft.report_id;
        button.textContent='Open BPO';
        if(!draft.created){
          location.assign('/?bpo='+encodeURIComponent(order.bpoId));
          return;
        }
        await window.PropertyThesisBPO.createRrr(order.bpoId,sources,hide);
        field('status').textContent='';
      }catch(error){field('status').textContent=error.message;}
      finally{button.disabled=false;}
    };
    return button;
  }
  function rowFolderButton(order){
    const button=el('button','Folder');
    button.type='button';
    button.className='od-folder-button';
    button.setAttribute('aria-label','Open folder for '+order.address);
    button.onclick=async()=>{
      button.disabled=true;
      const status=field('status');
      try{
        const {data,error}=await db.rpc('desktop_order_folder',{job_id:order.id});
        if(error)throw error;
        if(!data?.url){
          status.textContent=data?.pending?'OneDrive folder pending. Try again shortly.':'OneDrive folder not found.';
          return;
        }
        await launchOrderFolder(order.id);
        status.textContent='';
      }catch{status.textContent='Unable to open the OneDrive folder. Try again.';}
      finally{button.disabled=false;}
    };
    return button;
  }
  function syncListField(value){
    const select=field('destination');
    field('destination-label').hidden=namedLists.length===0;
    select.replaceChildren(new Option('Main dashboard',''),...namedLists.map(name=>new Option(name,name)));
    select.value=namedLists.includes(value)?value:'';
  }
  function fillAppointment(o){
    field('appointment').value='';
    field('appointment-end').value='';
    if(o?.appointment)field('appointment').value=easternInput(new Date(o.appointment));
    if(o?.appointment && o.appointment_window){
      const end=appointmentEnd(o);
      field('appointment-end').value=easternInput(end).slice(11);
    }
    syncEndTimeField();
  }
  async function edit(o){
    if(!await canLeave())return;
    if(o && editing?.id===o.id)o=editing;
    dirty=false;
    populateClients(o?.client);
    editing=o;photosOverridden=false;draftId=o?.id||crypto.randomUUID();const f=field('form');f.reset();setInvoiceOptions(false);field('error').textContent='';
    const destination=o?o.list_name:(currentList==='open'?selectedList:'');
    syncListField(destination);
    field('loe-handled').hidden=!o?.missing_loe;
    field('details').setAttribute('aria-label',o?'Order for '+o.address:destination?'New task':'New order');
    field('kind').querySelector('[data-historical]')?.remove();
    if(o?.kind && !kinds.includes(o.kind)){
      const legacy=new Option(o.kind,o.kind);
      legacy.dataset.historical='true';
      field('kind').append(legacy);
    }
    updateRequirements();
    field('source').hidden=!o?.todo_title;
    if(o?.todo_title)field('source').textContent='Microsoft To Do: '+o.todo_title+' · Completed '+new Date(o.todo_completed_at).toLocaleDateString();
    for(const k of ['address','kind','client','purpose','due','notes'])field(k).value=o?.[k]||'';
    renderContacts(o?.points_of_contact);
    field('fee').value=o?.fee ?? '';
    field('invoice-lines').replaceChildren();updateRequirements();
    field('photos').checked=!!o?.needs_photos;
    field('appointment-needed').checked=!!o?.appointment_needed;
    field('vacant').checked=!!o?.vacant;
    field('velocity').checked=!!o?.velocity;
    field('order-link').value=o?.order_link || '';
    field('lockbox-code').value=o?.lockbox_code || '';
    field('gate-code').value=o?.gate_code || '';
    field('showingtime-requested').checked=!!o?.showingtime_requested;
    field('showingtime-confirmed').checked=!!o?.showingtime_confirmed;
    updateOrderLink();
    fillAppointment(o);
    baseline=o?orderValues(o):null;
    field('save').hidden=!!o;
    field('retry-save').hidden=true;
    field('autosave-status').textContent='';
    field('details').hidden=false;showOrderInvoice(o?.id);render();field(o?'details':'address').focus();fieldApp?.recordView();
  }
  function orderValues(original){
      const client=field('client').value, address=field('address').value.replace(/[\r\n]+/g,' ').trim();
      return {address,needs_photos:field('photos').checked,
        vacant:field('vacant').checked,velocity:field('velocity').checked,
        showingtime_requested:field('showingtime-requested').checked,
        showingtime_confirmed:field('showingtime-confirmed').checked,
        points_of_contact:readContacts(),purpose:field('purpose').value.trim()||null,order_link:updateOrderLink(),lockbox_code:field('lockbox-code').value.trim()||null,gate_code:field('gate-code').value.trim()||null,fee:field('fee').value || null,appointment_needed:field('appointment-needed').checked,list_name:field('destination').value||null,kind:field('kind').value||null,client:client||null,due:field('due').value||null,notes:field('notes').value,...appointmentChanges(original)};
  }
  async function submit(event){
    event.preventDefault();const save=field('save');if(save.disabled)return;save.disabled=true;
    const version=generation,original=editing;
    try{
      if(original){await flushExisting();return;}
      const changes=orderValues(null);
      if(!changes.address)throw Error('Enter the address.');
      if(!field('billing').disabled){
        changes.invoice_target=field('invoice-target').value.trim()||null;
        changes.invoice_extra_lines=Array.from(field('invoice-lines').children,row=>{
          const [description,amount,date]=row.querySelectorAll('input');
          if(!description.value.trim())throw Error('Enter a description for each invoice line.');
          return {kind:row.querySelector('select').value,description:description.value.trim(),amount:Number(amount.value),date:date.value};
        });
      }
      const {error}=await db.from('field_orders').insert({...changes,id:draftId});
      if(error&&error.code!=='23505')throw error;
      if(error){const r=await db.from('field_orders').select('id').eq('id',draftId).maybeSingle();if(!r.data)throw error;}
      if(version===generation){closeDetails();await load();}
    }catch(e){if(version===generation)field('error').textContent=e.message;}finally{save.disabled=false;}
  }
  function mount(){
    const anchor=document.querySelector(fieldApp?'#fieldPhotos':'#appNavNew');if(!membership||!anchor)return;
    if(!menu){menu=el('button','Dashboard');menu.id='ptOrderNav';menu.className='app-nav-action';menu.onclick=open;}
    if(menu.nextElementSibling!==anchor)anchor.before(menu);
    if(panel)return;
    panel=el('section');panel.id='ptOrders';panel.innerHTML=`
      <header><div><small>ORDER MANAGEMENT</small><h1>Dashboard</h1><p id="od-count" aria-live="polite"><span id="od-total"></span><span id="od-today"></span><span id="od-overdue"></span></p></div></header>
      <nav><button id="od-new">New order</button><button id="od-new-list">New List</button><button type="button" id="od-main-open">Open orders</button><span class="od-open-picker" id="od-picker" hidden><select id="od-open" aria-label="Open orders lists"><option value="">Open orders</option></select></span><button id="od-rename-list" hidden>Rename list</button><button id="od-delete-list" hidden>Delete list</button><button id="od-hold">On Hold</button><button id="od-toggle-hold" type="button" hidden></button><button id="od-completed">Completed</button><button type="button" id="od-automations" aria-haspopup="dialog">Automations</button><button type="button" id="od-manage-clients">Manage clients</button><a id="od-calendar" href="https://outlook.cloud.microsoft/calendar/" target="_blank" rel="noopener">Calendar</a>${fieldApp?'':'<button type="button" id="od-setup-folders">Setup Folders</button>'}</nav>
      <dialog closedby="any" id="od-clients-dialog" aria-labelledby="od-clients-title">
      <h2 id="od-clients-title">Manage clients</h2>
      <form id="od-add-client-form"><label>New client name<input id="od-new-client" maxlength="160" required></label>
      <button id="od-add-client">Add client</button></form>
      <label>Existing client<select id="od-client-choice"></select></label>
      <label>Linked QuickBooks customer<select id="od-match-choice" disabled></select></label>
      <button type="button" id="od-save-match" disabled>Save match</button>
      <button type="button" id="od-remove-client" disabled>Remove from dropdown</button>
      <button type="button" id="od-close-clients">Close</button><p id="od-client-message" role="status"></p></dialog>
      <form id="od-list-form" hidden><label>List name<input id="od-name" maxlength="80" required></label>
      <button id="od-create-list">Create list</button> <button type="button" id="od-cancel-list">Cancel</button></form>
      <label>Search all orders<input id="od-search" type="search" placeholder="Address, client, order type, or notes"></label>
      <section id="od-maps-issues" role="status" hidden></section><p id="od-status" role="status"></p><div class="od-columns"><div><p id="od-completed-total" hidden></p><div id="od-list"></div><button id="od-prev" hidden>Previous page</button> <button id="od-next" hidden>Next page</button></div>
      <aside id="od-details" aria-label="Order" tabindex="-1" hidden><form id="od-form">
      <div class="od-address-row"><label><span id="od-address-label">Property address</span>${fieldApp?'<textarea id="od-address" rows="2" maxlength="500" required></textarea>':'<input id="od-address" maxlength="500" required>'}</label><button type="button" id="od-cancel">Close</button></div>
      <div class="od-needs-flags">
      <label><input type="checkbox" id="od-photos"> Photos needed</label>
      <label><input type="checkbox" id="od-appointment-needed"> Appointment Needed</label>
      <label><input type="checkbox" id="od-vacant"> Vacant</label>
      <label><input type="checkbox" id="od-velocity"> Velocity</label>
      </div>
      <div class="od-fee-invoice od-entry-codes">
      <label>Order fee ($)<input type="number" id="od-fee" inputmode="decimal" min="0" max="9999999999.99" step="0.01"></label>
      <div id="od-invoice-group" role="group" aria-labelledby="od-invoice-title" hidden><label id="od-invoice-title">QuickBooks invoice</label><div id="od-invoice" role="status"></div><button id="od-loe-handled" type="button" hidden title="Clear Missing LOE after attaching the letter yourself">Added Manually</button></div>
      <button id="od-invoice-summary" type="button" aria-expanded="false" aria-controls="od-invoice-options" hidden>Invoice options</button></div>
      <fieldset id="od-billing" aria-label="QuickBooks invoice options"><p id="od-monthly" hidden>This BPO uses the date entered as its service date on the client's monthly invoice.</p>
      <div id="od-invoice-options" hidden><label>Existing open invoice number (optional)<input id="od-invoice-target" maxlength="21"></label><div id="od-invoice-lines"></div><button type="button" id="od-add-line">Add invoice line</button></div></fieldset>
      <label id="od-destination-label" hidden>List<select id="od-destination"></select></label>
      <p id="od-source" hidden></p>
      <label>Order type<select id="od-kind" required></select></label>
      <label>Client<select id="od-client" required></select></label>
      <label>Purpose of Order<input id="od-purpose" type="text"></label>
      <div class="od-entry-codes"><label>Lockbox Code<input id="od-lockbox-code" type="text" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
      <label>Gate Code<input id="od-gate-code" type="text" autocomplete="off" autocapitalize="none" spellcheck="false"></label></div>
      <label>Order Link<input id="od-order-link" type="text" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="https://"></label>
      <a id="od-open-order-link" target="_blank" rel="noopener noreferrer" hidden>Open order link</a>
      <label>Due date<input type="date" id="od-due" required></label>
      <div class="od-appointment-fields">
      <label>Appointment date and start time (Eastern, optional)<input type="datetime-local" id="od-appointment"></label>
      <label hidden id="od-appointment-end-label">End time (Eastern, optional)<input type="time" id="od-appointment-end"></label>
      <div class="od-needs-flags" id="od-showingtime-flags">
        <label><input id="od-showingtime-requested" type="checkbox"> Requested via ShowingTime</label>
        <label><input id="od-showingtime-confirmed" type="checkbox"> Confirmed via ShowingTime</label>
      </div>
      </div>
      <div id="od-contacts"></div>
      <label>Notes<textarea id="od-notes" rows="5"></textarea></label>
      <p id="od-error" role="alert"></p>
      <span id="od-autosave-status" role="status"></span><button type="button" id="od-retry-save" hidden>Retry save</button><button id="od-save">Save order</button></form></aside></div>
      <dialog id="od-maps-dialog" aria-labelledby="od-maps-title">
        <form id="od-maps-form"><h2 id="od-maps-title">Address Issue</h2><p id="od-maps-reason"></p>
        <label>Address for Google Maps<input id="od-maps-address" required maxlength="500"></label>
        <button id="od-maps-retry" type="submit">Retry Google Maps</button> <button id="od-maps-close" type="button">Cancel</button>
        <p id="od-maps-message" role="status"></p></form></dialog>
      <dialog id="od-attempt-dialog" aria-labelledby="od-attempt-title" closedby="any"><h2 id="od-attempt-title">Record contact attempt</h2><p id="od-attempt-context"></p>
      <button type="button" id="od-attempt-call">Call</button> <button type="button" id="od-attempt-text">Text</button> <button type="button" id="od-attempt-cancel">Cancel</button></dialog>
      <dialog id="od-phone-dialog" aria-labelledby="od-phone-number" closedby="any">
      <h2 id="od-phone-number"></h2><a id="od-call-number">Call</a> <a id="od-text-number">Text</a> <a id="od-manual-text" ${fieldApp?'hidden':''}>Manual text</a>
      <button id="od-phone-cancel" type="button">Cancel</button></dialog>`;
    field('automations').onclick=async()=>{
      const view=panel, signedIn=account, button=field('automations');
      button.disabled=true;
      try{
        const {openAutomations}=await import('./dashboard-automations.mjs?v=stewart-standby-20261231-b1');
        if(panel===view && account===signedIn)openAutomations(view,db,signedIn);
      }catch{if(panel===view)field('status').textContent='Automations could not load. Refresh the dashboard and try again.';}
      finally{button.disabled=false;}
    };
    field('loe-handled').onclick=async()=>{
      if(!editing?.missing_loe)return;
      try{
        if(!await flushExisting())return;
        const saved=await update(editing,{missing_loe:false});
        if(editing?.id===saved.id){editing=saved;field('loe-handled').hidden=true;}
        await load();
      }
      catch(e){field('error').textContent=e.message;}
    };
    field('attempt-cancel').onclick=()=>field('attempt-dialog').close();
    for(const id of ['call-number','text-number','manual-text','phone-cancel'])field(id).onclick=()=>field('phone-dialog').close();
    if(!fieldApp)field('text-number').onclick=async event=>{
      if(field('text-number').dataset.initialSent==='true'){field('phone-dialog').close();return;}
      event.preventDefault();
      const number=field('text-number').getAttribute('href').slice(4);
      field('phone-dialog').close();
      try{const {openInitialText}=await import('./order-initial-text.mjs?v=1');
        openInitialText({number,kind:field('kind').value,client:field('client').value,address:field('address').value});
      }catch(e){field('error').textContent='Could not open the text composer. Please refresh and try again.';}
    };
    if(fieldApp){
      document.getElementById('fieldDashboardHost').append(panel);
      const calendar=field('calendar');
      calendar.id='fieldCalendar';
      document.getElementById('fieldPhotos').after(calendar);
      const orderButtons=el('div');
      orderButtons.className='od-field-order-buttons';
      field('new').before(orderButtons);
      for(const id of ['new','main-open','picker','hold','completed'])orderButtons.append(field(id));
      menu.onclick=async()=>{
        if(!fieldApp.canShowDashboard() || !await canLeave())return;
        currentList='open';selectedList='';page=0;clearTimeout(searchTimer);
        field('search').value='';field('list-form').hidden=true;
        closeDetails();
        open();
        window.scrollTo(0,0);
      };
      const photosTab=document.getElementById('fieldPhotos');
      photosTab.parentElement.hidden=false;
      menu.setAttribute('aria-pressed','false');
      photosTab.onclick=()=>{if(document.body.classList.contains('pt-orders-open')){hide();fieldApp.resumePhotos();fieldApp.recordView();}};
    }else document.querySelector('#appNavShell').after(panel);
    field('search').oninput=()=>{
      ++request;
      clearTimeout(searchTimer);
      page=0;
      searchTimer=setTimeout(load,200);
    };
    for(const [id,direction] of [['prev',-1],['next',1]]){
      field(id).onclick=async()=>{if(!await canLeave())return;closeDetails();page+=direction;field('prev').hidden=field('next').hidden=true;load();};
    }
    field('kind').onchange=()=>{updatePhotoDefault();updateRequirements();};
    field('client').onchange=()=>{updatePhotoDefault();updateRequirements();};
    field('add-line').onclick=addInvoiceLine;
    field('appointment').oninput=syncEndTimeField;
    field('appointment').onchange=syncEndTimeField;
    field('toggle-hold').onclick=async()=>{
      const order=editing,button=field('toggle-hold');
      if(!order || order.complete || button.disabled || !await canLeave())return;
      button.disabled=true;
      try{
        await update(editing,{on_hold:!order.on_hold});
        closeDetails();await load();
      }catch(error){field('status').textContent=error.message;}
      finally{button.disabled=false;}
    };
    field('invoice-summary').onclick=()=>setInvoiceOptions(field('invoice-options').hidden);
    field('invoice-options').addEventListener('invalid',()=>setInvoiceOptions(true),true);
    field('form').oninput=field('form').onchange=event=>{
      if(!event.target.closest('#od-invoice-group'))markChanged();
    };
    field('retry-save').onclick=flushExisting;
    field('order-link').oninput=updateOrderLink;
    field('photos').onchange=()=>{photosOverridden=true;};
    field('kind').append(new Option('Choose order type',''),...kinds.map(k=>new Option(kindLabel(k),k)));
    field('new').onclick=()=>edit(null);field('cancel').onclick=async()=>{if(await canLeave())closeDetails();};field('form').onsubmit=submit;
    async function switchList(status,name=''){
      if(!await canLeave())return false;
      closeDetails();
      field('search').value='';page=0;clearTimeout(searchTimer);
      field('list-form').hidden=true;
      currentList=status;selectedList=name;
      load();
      return true;
    }
    field('destination').onchange=updateRequirements;
    field('main-open').onclick=()=>switchList('open');
    field('open').onchange=async()=>{
      if(!await switchList('open',field('open').value)){
        field('open').selectedIndex=currentList==='open' && !searchText()?namedLists.indexOf(selectedList)+2:0;
      }
    };
    for(const status of ['hold','completed'])field(status).onclick=()=>switchList(status);
    let renameFrom=null;
    async function openListForm(originalName){
      if(!await canLeave())return;
      closeDetails();
      renameFrom=originalName;
      field('create-list').textContent=originalName?'Save name':'Create list';
      field('name').value=originalName || '';
      field('list-form').hidden=false;
      field('name').focus();
      field('name').select();
    }
    field('new-list').onclick=()=>openListForm(null);
    field('rename-list').onclick=()=>openListForm(selectedList);
    field('delete-list').onclick=async()=>{
      const name=selectedList,button=field('delete-list'),version=generation;
      if(!name || button.disabled || !await canLeave())return;
      if(!window.confirm('Delete “'+name+'”? Its open tasks will move to Open orders. Held and completed tasks will keep their status.'))return;
      closeDetails();
      button.disabled=true;
      try{
        const {error}=await db.from('order_lists').delete().eq('name',name);
        if(error)throw error;
        if(version===generation)switchList('open');
      }catch(e){if(version===generation)field('status').textContent=e.message;}
      finally{button.disabled=false;}
    };
    field('cancel-list').onclick=()=>{field('list-form').hidden=true;};
    field('list-form').onsubmit=async event=>{
      event.preventDefault();
      const name=field('name').value.trim(),button=field('create-list'),version=generation;
      if(button.disabled)return;
      if(!name || name.toLowerCase()==='open orders'){
        field('status').textContent='Choose a different list name.';return;
      }
      button.disabled=true;
      try{
        const table=db.from('order_lists');
        const {error}=renameFrom
          ? await table.update({name}).eq('name',renameFrom).select('name').single()
          : await table.insert({name});
        if(error)throw Error(error.code==='23505'?'A list with that name already exists.':error.message);
        if(version!==generation)return;
        field('list-form').reset();field('list-form').hidden=true;
        switchList('open',name);
      }catch(e){if(version===generation)field('status').textContent=e.message;}
      finally{button.disabled=false;}
    };
    const clientChoice=field('client-choice'),removeClient=field('remove-client');
    let linked=new Map(),customers=[],matchesLoaded=false,matchBusy=false;
    const matchChoice=field('match-choice');

    function showMatch(){
      const match=linked.get(clientChoice.value);
      const select=customers.find(c=>match?.customer_id?c.id===match.customer_id:c.name===match?.customer_name);
      const emptyLabel=!clientChoice.value || !matchesLoaded ? 'Choose an existing client' : match ? 'Unmatched' : 'No QuickBooks customer linked';
      matchChoice.replaceChildren(new Option(emptyLabel,''),...customers.map(c=>new Option(c.name,c.id)));
      if(match && !select)matchChoice.add(new Option(match.customer_name+' (unavailable)','current'));
      matchChoice.value=select?.id || (match?'current':'');
      matchChoice.disabled=matchBusy || !matchesLoaded || !clientChoice.value;
      field('save-match').disabled=true;
      removeClient.disabled=matchBusy || !clientChoice.value;
    }
    function showClientChoices(){
      clientChoice.replaceChildren(new Option('Choose client',''),
        ...clients.filter(c=>c.listed!==false).map(c=>new Option(c.name,c.name)));
      showMatch();
    }
    function refreshClientDropdowns(){
      const selected=field('client').value;
      populateClients(editing?.client);
      field('client').value=selected;
      showClientChoices();
    }
    field('add-client-form').onsubmit=async event=>{
      event.preventDefault();
      const name=field('new-client').value.trim(),button=field('add-client'),version=generation;
      if(button.disabled)return;
      if(!name){field('client-message').textContent='Enter a client name.';return;}
      button.disabled=true;
      try{
        const added=await qbo('saveCustomerMatch',{add:true,client:name,autoMatch:true});
        if(version!==generation)return;
        const data=added.client;
        if(added.match){
          linked.set(data,added.match);
          if(added.match.customer_id && !customers.some(c=>c.id===added.match.customer_id)){
            customers.push({id:added.match.customer_id,name:added.match.customer_name});
            customers.sort((a,b)=>a.name.localeCompare(b.name));
          }
        }else linked.delete(data);
        ++request;
        const existing=clients.find(c=>c.name===data);
        if(existing)existing.listed=true;
        else{
          clients.push({name:data,listed:true,monthly_bpo:added.monthly_bpo});
          clients.sort((a,b)=>a.name.localeCompare(b.name));
        }
        refreshClientDropdowns();
        clientChoice.value=data;
        showMatch();
        field('add-client-form').reset();
        field('client-message').textContent=added.match?'Client saved and linked to QuickBooks.':'Client saved. Choose a QuickBooks customer below to link it.';
      }catch(e){if(version===generation)field('client-message').textContent=e.message;}
      finally{button.disabled=false;}
    };
    let directoryRequest=0;
    field('manage-clients').onclick=async()=>{
      const ticket=++directoryRequest,version=generation;
      matchesLoaded=false;linked=new Map();customers=[];
      showClientChoices();
      field('add-client').disabled=true;
      field('client-message').textContent='Loading QuickBooks customer matches...';
      field('clients-dialog').showModal();
      try{
        const data=await qbo('customerDirectory');
        if(version!==generation || ticket!==directoryRequest)return;
        linked=new Map(data.matches.map(m=>[m.client,m]));customers=data.customers;
        matchesLoaded=true;showClientChoices();
        field('add-client').disabled=false;
        field('client-message').textContent=data.unavailable?'QuickBooks customers could not be loaded. Saved matches are shown.':'';
      }catch(e){if(version===generation && ticket===directoryRequest)field('client-message').textContent=e.message;}
    };
    matchChoice.onchange=()=>{field('save-match').disabled=matchChoice.disabled || matchChoice.value==='current';};
    field('save-match').onclick=async()=>{
      if(matchBusy || !matchesLoaded || !clientChoice.value)return;
      const version=generation,client=clientChoice.value,previous=linked.get(client);
      matchBusy=true;clientChoice.disabled=matchChoice.disabled=removeClient.disabled=field('save-match').disabled=true;
      try{
        const data=await qbo('saveCustomerMatch',{client,customerId:matchChoice.value,previous:previous?.customer_id ?? previous?.customer_name ?? ''});
        if(version!==generation)return;
        if(data.match)linked.set(client,data.match);else linked.delete(client);
        showClientChoices();clientChoice.value=client;
        field('client-message').textContent=data.match?'Match saved for '+client+'.':client+' is now unmatched.';
      }catch(e){if(version===generation)field('client-message').textContent=e.message;}
      finally{matchBusy=false;clientChoice.disabled=false;if(version===generation)showMatch();}
    };
    field('close-clients').onclick=()=>field('clients-dialog').close();
    clientChoice.onchange=showMatch;
    removeClient.onclick=async()=>{
      const name=clientChoice.value,version=generation;
      if(!name || removeClient.disabled)return;
      removeClient.disabled=clientChoice.disabled=true;
      try{
        const {error}=await db.from('order_clients').update({listed:false}).eq('name',name).select('name').single();
        if(version!==generation)return;
        if(error)throw error;
        ++request;
        const client=clients.find(c=>c.name===name);
        if(client)client.listed=false;
        refreshClientDropdowns();
        field('client-message').textContent=name+' removed from the dropdown.';
      }catch(e){if(version===generation)field('client-message').textContent=e.message;}
      finally{
        clientChoice.disabled=false;
        removeClient.disabled=!clientChoice.value;
      }
    };
    if(!fieldApp){
      const returnToOrders=event=>{
        if(!document.body.classList.contains('pt-photos-open'))return;
        const control=event.target.closest('nav button,nav select');
        if(!control || (control.tagName==='SELECT' && event.type!=='change'))return;
        window.PropertyThesisDesktopPhotos.close();
        document.body.classList.add('pt-orders-open');
        window.AppNavigationToolbar?.refresh();
      };
      panel.addEventListener('click',returnToOrders,true);
      panel.addEventListener('change',returnToOrders,true);
    }
    if(!fieldApp)panel.addEventListener('click',event=>{
      if(event.target.closest('#ptPhotoLibrary') && !event.ctrlKey && !event.metaKey && !event.shiftKey){
        if(!field('details').hidden)closeDetails();
        hide();
      }
    });
    if(!fieldApp)field('setup-folders').onclick=setupFolders;
    if(!fieldApp)field('calendar').onclick=event=>{
      if(event.defaultPrevented || !/Edg\//.test(navigator.userAgent))return;
      event.preventDefault();
      field('status').textContent='To open your existing Outlook tab, reload PropertyThesis Importers in Edge, then refresh this dashboard.';
    };
    if(fieldApp){
      fieldApp.dashboard={
        view:()=>({screen:'dashboard',list:currentList,name:selectedList,page,search:searchText(),
          detail:field('details').hidden?null:editing?.id || 'new'}),
        hide:async()=>{if(!await canLeave())return false;hide();return true;},
        restore:async view=>{
          const sameDetail=!field('details').hidden && (editing?.id || 'new')===view.detail;
          if(!sameDetail && !await canLeave())return false;
          if(!sameDetail)closeDetails();
          currentList=view.list;selectedList=view.name;page=view.page;field('search').value=view.search;
          open();
          if(view.detail && !sameDetail){
            if(view.detail==='new')edit(null);
            else{
              const {data,error}=await db.from('field_orders').select('*').eq('id',view.detail).maybeSingle();
              if(error)throw error;
              if(data)edit(data);
            }
          }
          return true;
        }
      };
    }
    if(landing){landing=false;open();}
    else if(!fieldApp && new URLSearchParams(location.search).get('photos')==='1')load();
  }
  async function auth(session){
    const id=session?.user?.id||null;if(id===account)return;
    clearTimeout(midnightTimer);clearTimeout(searchTimer);page=0;openDates=[];
    clearTimeout(autosaveTimer);dirty=false;editing=null;baseline=null;
    const old=account;mapsIssues.clear();mapsPending.clear();account=id;const version=++generation;hide();menu?.remove();panel?.remove();panel=menu=membership=null;orders=[];clients=[];currentList='open';selectedList='';namedLists=[];
    if(fieldApp){
      document.getElementById('fieldViews').hidden=true;
      document.getElementById('fieldCalendar')?.remove();
    }
    if(!id){if(old)landing=fieldApp ? fieldApp.startOnDashboard : true;return;}
    const {data,error}=await db.from('order_members').select('photo_owner').eq('user_id',id).maybeSingle();
    if(version!==generation||error||!data)return;membership=data;mount();
  }
  function init(){
    db=window.PropertyThesisSession?.getClient();if(!db)return;
    db.auth.onAuthStateChange((_e,s)=>setTimeout(()=>auth(s),0));
    db.auth.getSession().then(({data})=>auth(data.session));
    new MutationObserver(mount).observe(document.body,{childList:true,subtree:true});
    // Wait for the final write before other toolbar handlers navigate away.
    window.addEventListener('click',event=>{
      if(!panel || !dirty || field('details').hidden || event.defaultPrevented)return;
      const target=event.target.closest('#appNavShell button,#appNavShell a,#ptBpoMenu button,#ptPhotoLibrary,#fieldPhotos');
      if(!target || target===menu || target.target==='_blank')return;
      event.preventDefault();event.stopImmediatePropagation();
      canLeave().then(ok=>{if(ok && target.isConnected)target.click();});
    },true);
    window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
    document.addEventListener('visibilitychange',()=>{if(document.hidden && editing && dirty)flushExisting();});
    window.addEventListener('online',()=>{if(editing && dirty)flushExisting();});
    document.addEventListener('click',e=>{const target=e.target.closest('#appNavShell button,#appNavShell a,#ptBpoMenu button');if(target && target!==menu && target.target!=='_blank'){landing=false;hide();}},true);
    // Outlook is imported once per minute. Check only schedule columns between
    // full loads, including while the list picker or an order editor is open.
    const scheduleKeys=['appointment','appointment_minutes','appointment_window'];
    const scheduleChanged=(a,b)=>scheduleKeys.some(k=>a[k]!==b[k]);
    const visible=()=>panel && membership && !document.hidden && document.body.classList.contains('pt-orders-open');
    let reading=false;
    async function refreshAppointments(){
      if(reading || !visible() || !orders.length)return;
      const version=generation,current=request,rows=orders;
      const valid=()=>version===generation && current===request && rows===orders && visible();
      reading=true;
      try{
        const {data,error}=await db.from('field_orders').select('id,'+scheduleKeys.join(',')).in('id',rows.map(o=>o.id));
        if(error || !valid())return;
        const fresh=new Map(data.map(r=>[r.id,r]));
        // Fetch complete versions only for changed appointments. Never pair
        // a fresh concurrency token with stale order fields.
        const changed=rows.filter(row=>{
          const next=fresh.get(row.id);
          return next && (scheduleChanged(row,next) ||
            (editing?.id===row.id && scheduleChanged(editing,next)));
        });
        if(!changed.length)return;
        const result=await db.from('field_orders').select('*').in('id',changed.map(row=>row.id));
        if(result.error || !valid())return;
        for(const latest of result.data){
          const row=changed.find(o=>o.id===latest.id);
          if(!row)continue;
          if(editing?.id===latest.id){
            // Preserve the form's original version on concurrent edits. The
            // existing save conflict check protects unsaved local changes.
            if(editing===row)editing={...row};
            const safe=!dirty && !saveInFlight &&
              ![field('appointment'),field('appointment-end')].includes(document.activeElement) &&
              Object.keys(latest).every(k=>k==='updated_at' || scheduleKeys.includes(k) ||
                JSON.stringify(editing[k])===JSON.stringify(latest[k]));
            if(safe){
              fillAppointment(latest);
              Object.assign(baseline,appointmentChanges(latest));
              editing={...editing,...latest};
            }
          }
          Object.assign(row,latest);
        }
        render();
      }catch{ /* Keep the current view on transient network errors and retry next tick. */ }
      finally{reading=false;}
    }
    function refreshVisibleOrders(){
      if(!visible())return;
      if(field('details').hidden &&
         field('list-form').hidden && !field('open').matches(':focus'))load();
      else refreshAppointments();
    }
    window.addEventListener('focus',refreshVisibleOrders);
    document.addEventListener('visibilitychange',refreshVisibleOrders);
    window.addEventListener('online',refreshVisibleOrders);
    window.addEventListener('pageshow',refreshVisibleOrders);
    setInterval(refreshAppointments,15000);
    setInterval(refreshVisibleOrders,60000);
    setInterval(()=>{if(!document.hidden && panel && document.body.classList.contains('pt-orders-open'))showMapsIssues(generation,request).catch(()=>{});},15000);

  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();
