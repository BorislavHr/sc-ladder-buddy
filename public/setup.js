/* Who are you? Asked once, at the first start. StarCraft knows: the matchmaking screen leaves your ID in its cache, and your
   account has the others, so usually there is nothing to type. IDs can be typed as well. */
(() => {
 const $=id=>document.getElementById(id);
 const make=(tag,text,parent,cls)=>{const e=document.createElement(tag);if(text!==undefined&&text!==null)e.textContent=text;if(cls)e.className=cls;parent?.append(e);return e;};
 const btn=(text,fn,parent,cls)=>{const b=make('button',text,parent,cls);b.type='button';b.onclick=fn;return b;};
 const isBarcode=name=>/^[Il1]+$/.test(name);
 const lower=v=>v.toLocaleLowerCase();
 const REGIONS={10:'US West',11:'US East',20:'Europe',30:'Korea',45:'Asia'};
 const LOOK_AGAIN_MS=3000,IDS_SHOWN=8;
 const dialog=$('setupDialog'),box=$('setupAccount'),nickname=$('setupNickname'),input=$('setupName'),chips=$('setupNames'),hint=$('setupHint');
 // Kept while the window is closed, so that a game that starts loading does not throw away what was typed.
 let info=null,declined=false,names=[],named=false,timer=null,drawn='';

 const account=()=>declined?null:info?.account??null;
 /** The nickname to start from: yours in Known Players, else the ID you play on, unless it is a barcode. */
 const suggested=()=>{
  const a=account();
  if(!a)return names[0]||'';
  return info.nickname||[a.name,...a.ids.map(id=>id.name)].find(name=>!isBarcode(name))||(a.battleTag||'').split('#')[0];
 };

 async function look(){
  clearTimeout(timer);
  const found=await window.buddy.setupInfo().catch(()=>null);
  if(!dialog.open)return;
  // What was found stays when StarCraft is closed meanwhile.
  if(found&&(found.account||!info))info=found;
  draw();
  if(!info?.account||(info.account.ids.length<2&&!info.account.battleTag))timer=setTimeout(()=>void look(),LOOK_AGAIN_MS);
 }

 function draw(){
  if(!named)nickname.value=suggested();
  $('setupOtherLabel').textContent=account()?'IDs on another Battle.net account of yours (optional)':'Your IDs';
  const now=JSON.stringify([info?info.account:0,declined]);
  if(now===drawn)return;
  drawn=now;
  box.replaceChildren();
  const found=info?.account;
  if(!info){make('p','Looking for your account in StarCraft…',box);return;}
  if(!found){
   make('p','Your IDs show up here by themselves:',box);
   const steps=make('ol',undefined,box);
   make('li','Start StarCraft: Remastered and log in to Battle.net.',steps);make('li','Open the ranked matchmaking screen.',steps);
   make('p','Or type them below.',box);
   return;
  }
  if(declined){make('p','Type your IDs below instead.',box);btn('Use the account found in StarCraft',()=>{declined=false;draw();},box,'button ghost');return;}
  make('span','Found in StarCraft',box,'kp-label small');
  if(found.battleTag)make('strong',found.battleTag,box,'setup-tag');
  const list=make('div',undefined,box,'kp-namechips');
  for(const id of found.ids.slice(0,IDS_SHOWN)){const chip=make('span',undefined,list,'setup-id');make('span',id.name,chip,isBarcode(id.name)?'barcode':'');make('span',` ${REGIONS[id.gateway]||''}`,chip,'live-region');}
  if(found.ids.length>IDS_SHOWN)make('span',`and ${found.ids.length-IDS_SHOWN} more`,list,'kp-muted');
  make('p',found.ids.length>1?'Every ID on this account counts as you.':'Your other IDs on this account count as you as well.',box,'kp-help');
  btn('This is not my account',()=>{declined=true;draw();},box,'button ghost setup-decline');
 }

 function drawNames(){
  chips.replaceChildren();
  for(const name of names){
   const chip=make('span',undefined,chips,'kp-namechip');make('span',name,chip,'kp-namechip-text');
   btn('×',()=>{names=names.filter(n=>n!==name);drawNames();draw();},chip,'kp-namechip-remove').setAttribute('aria-label',`Remove ${name}`);
  }
 }
 /** Takes over what is typed; false when some of it cannot be used. */
 function add(){
  const problems=[];
  for(const name of input.value.split(/[\r\n,;]+/).map(v=>v.trim()).filter(Boolean)){
   if(isBarcode(name))problems.push(`"${name}" is a barcode: typed, it cannot be told from others. Press "This is me" on your card in your next game with it.`);
   else if(name.length>120)problems.push('That ID is too long.');
   else if(!names.some(n=>lower(n)===lower(name)))names.push(name);
  }
  input.value='';hint.textContent=problems.join(' ');
  drawNames();draw();
  return !problems.length;
 }

 $('setupAdd').onclick=()=>{add();input.focus();};
 input.onkeydown=event=>{if(event.key==='Enter'&&!event.isComposing&&input.value.trim()){event.preventDefault();add();}};
 nickname.oninput=()=>{named=Boolean(nickname.value.trim());};
 $('setupForm').onsubmit=async event=>{
  event.preventDefault();
  if(!add())return;
  const a=account();
  if(!a&&!names.length){hint.textContent='Type at least one ID that you play on.';input.focus();return;}
  const name=nickname.value.trim()||suggested();
  if(!name){hint.textContent='Type a nickname.';nickname.focus();return;}
  try{await window.buddy.finishSetup({nickname:name,account:a?a.ids:[],names});dialog.close();}
  catch(error){hint.textContent=`It could not be saved: ${String(error?.message||error).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/,'')}`;}
 };
 $('setupLater').onclick=()=>{void window.buddy.skipSetup();dialog.close();};
 // Escape is Later too; a game that starts loading closes the window without an answer.
 dialog.addEventListener('cancel',()=>void window.buddy.skipSetup());
 dialog.addEventListener('close',()=>clearTimeout(timer));

 window.setup={open(){if(dialog.open)return;hint.textContent='';dialog.showModal();draw();drawNames();void look();}};
})();
