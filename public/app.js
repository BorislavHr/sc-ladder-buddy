/* Draws the state that the main process sends (src/buddy.ts). The page decides nothing: it shows who is in the game that
   is loading, the opponent's IDs best first, and the scout card as it fills in. */
(() => {
 const $=id=>document.getElementById(id);
 const make=(tag,text,parent,cls)=>{const e=document.createElement(tag);if(text!==undefined&&text!==null)e.textContent=text;if(cls)e.className=cls;parent?.append(e);return e;};
 const btn=(text,fn,parent,cls='button')=>{const b=make('button',text,parent,cls);b.type='button';b.onclick=fn;return b;};
 /** IDs listed before "Show more". */
 const MAX_IDS=5;
 const RANKS=['','F','E','D','C','B','A','S'];
 const REGIONS={10:'US West',11:'US East',20:'Europe',30:'Korea',45:'Asia'};
 const lower=v=>String(v||'').toLocaleLowerCase();
 const region=id=>REGIONS[id]||`Region ${id}`;
 const playerKey=p=>`${p.gateway}|${lower(p.name)}`;
 const ref=p=>({name:p.name,gateway:p.gateway});
 /** Word joiners (U+2060) keep the two numbers on one line. */
 const record=(w,l)=>`${w}\u2060–\u2060${l}`;
 const clock=ms=>new Date(ms).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'});
 /** When a game that is over was: the day too, when it was not today. */
 const playedAt=ms=>{const at=new Date(ms),today=at.toDateString()===new Date().toDateString();return at.toLocaleString([],{...(today?{}:{day:'numeric',month:'short'}),hour:'2-digit',minute:'2-digit'});};
 /** Names of only I, l and 1 get the font that tells them apart. */
 const isBarcode=name=>/^[Il1]+$/.test(name);
 const allIds=new Set();
 const title=$('title'),tracking=$('tracking'),help=$('helpDialog');
 /** Drawn anew each time, then compared with what is on the page (update). */
 let lead,notice,body;
 let state=null,shownGameId=null,pictureOf=null,pictureUrl=null,asked=false;
 /** The last game that was ready; undefined until the first state, whose game is no news. */
 let readyId;

 tracking.onchange=()=>void window.buddy.setTracking(tracking.checked);
 $('helpButton').onclick=()=>help.showModal();
 $('closeHelp').onclick=()=>help.close();
 $('helpRepair').onclick=()=>void window.buddy.repairCache();
 $('settingsButton').onclick=()=>{$('settingsNote').textContent='';$('settingsDialog').showModal();};
 $('closeSettings').onclick=()=>$('settingsDialog').close();
 $('playSound').onclick=()=>beep();
 /** What went wrong in the main process, without Electron's "Error invoking remote method" in front. */
 const reason=error=>String(error?.message||error).replace(/^Error invoking remote method '[^']*': (\w*Error: )?/,'');
 $('closeRepalyzer').onclick=()=>$('repalyzerDialog').close();
 $('getRepalyzer').onclick=()=>{void window.buddy.repalyzer('get');$('repalyzerDialog').close();};
 /** Opens the Repalyzer, or says where to get it. */
 async function repalyzer(command){
  if(!state.repalyzer.installed){$('repalyzerDialog').showModal();return;}
  try{await window.buddy.repalyzer(command);}catch(error){window.knownPlayers.toast(reason(error),'error','Repalyzer');}
 }
 for(const[id,name]of[['optionSound','sound'],['optionOpen','openWithStarCraft'],['optionRepalyzer','repalyzer']])$(id).onchange=async event=>{
  $('settingsNote').textContent='';
  try{await window.buddy.setOption(name,event.target.checked);}
  catch(error){$('settingsNote').textContent=reason(error);draw();}
 };
 $('optionText').onchange=async event=>{try{await window.buddy.setOption('textSize',Number(event.target.value));}catch(error){$('settingsNote').textContent=reason(error);draw();}};
 $('openReleases').onclick=()=>void window.buddy.openReleases();
 void window.buddy.version().then(version=>{$('version').textContent=`SC Ladder buddy ${version}`;});
 window.buddy.onState(next=>{state=next;draw();});
 void window.buddy.getState().then(first=>{state??=first;draw();});

 // ---- Only what changed is touched: a button that is being pressed, the focus and a selection outlast an update ----
 const sign=n=>n.nodeType===1?`${n.tagName}|${n.className}|${n.dataset.key||''}|${n.tagName==='BUTTON'?n.textContent:''}`:`#${n.nodeType}`;
 function update(live,next){
  const left=[...live.childNodes],pairs=[...next.childNodes].map(node=>{
   const at=left.findIndex(old=>sign(old)===sign(node));
   return[node,at<0?null:left.splice(at,1)[0]];
  });
  for(const old of left)old.remove();
  let here=live.firstChild;
  for(const[node,old]of pairs){
   if(!old){live.insertBefore(node,here);continue;}
   if(old===here)here=here.nextSibling;else live.insertBefore(old,here);
   if(old.nodeType!==1){if(old.nodeValue!==node.nodeValue)old.nodeValue=node.nodeValue;continue;}
   for(const{name}of[...old.attributes])if(!node.hasAttribute(name))old.removeAttribute(name);
   for(const{name,value}of node.attributes)if(old.getAttribute(name)!==value)old.setAttribute(name,value);
   old.onclick=node.onclick;
   update(old,node);
  }
 }

 function draw(){
  lead=make('p');notice=make('div');body=make('div');
  drawPage();
  $('notice').className=notice.className;
  update($('lead'),lead);update($('notice'),notice);update($('body'),body);
  // The first start: who are you? Not over a game; its card asks the same.
  if(state.setup&&!state.game&&!asked){asked=true;window.setup.open();}
 }

 /** Two short soft tones, made here: there is no sound file. */
 function beep(){
  const audio=new AudioContext(),start=audio.currentTime+.05;
  [[880,0],[1174.66,.13]].forEach(([pitch,after],i)=>{
   const tone=audio.createOscillator(),volume=audio.createGain(),at=start+after;
   tone.frequency.value=pitch;
   volume.gain.setValueAtTime(0,at);volume.gain.linearRampToValueAtTime(.25,at+.012);volume.gain.exponentialRampToValueAtTime(.001,at+.2);
   tone.connect(volume).connect(audio.destination);
   tone.start(at);tone.stop(at+.21);
   if(i)tone.onended=()=>void audio.close();
  });
 }

 function drawPage(){
  const game=state.game;
  if(state.ready&&readyId!==undefined&&state.ready!==readyId&&state.options.sound)beep();
  readyId=state.ready||readyId||null;
  $('optionSound').checked=state.options.sound;$('optionOpen').checked=state.options.openWithStarCraft;$('optionRepalyzer').checked=state.options.repalyzer;$('optionText').value=String(state.options.textSize);
  tracking.checked=state.tracking;
  $('connection').dataset.state=state.tracking?state.connection.state:'checking';
  $('connectionText').textContent=state.tracking?state.connection.title:'Paused';
  $('connection').title=state.tracking?state.connection.title:'Paused';
  $('knownPlayersButton').classList.toggle('has-news',state.newLists);
  $('knownPlayersButton').title=state.newLists?'Newer player lists came with this version: see Lists & groups.':'';
  $('eyebrow').textContent=!state.tracking?'PAUSED':game&&state.over?'LAST GAME':'LIVE';
  $('eyebrow').classList.toggle('is-past',!state.tracking||Boolean(game&&state.over));
  drawNotice();
  $('helpNote').textContent=state.repairNote||'';
  $('helpRepair').disabled=state.repairNote==='Repairing…';
  wantPicture(state.tracking?game?.mapHash??null:null);
  if(game&&game.id!==shownGameId){shownGameId=game.id;allIds.clear();window.knownPlayers.stepAside();help.close();document.querySelector('.workspace').scrollTop=0;}
  if(!state.tracking){
   title.textContent='Live tracking is off';
   lead.textContent='Turn it on and your next ladder opponent appears here.';
   drawHow();return;
  }
  if(!game){
   title.textContent='Waiting for your next ladder game';
   lead.textContent='Your opponent shows up here when the loading screen starts, about 10 seconds before the game. Keep this window on a second screen: you never need to switch to it.';
   drawHow();return;
  }
  const players=game.players,opponents=players.filter(p=>!p.isMe);
  const mine=players.length-opponents.length===1?players.find(p=>p.isMe):null;
  title.textContent=mine&&opponents.length===1?`${state.over?'Last opponent':'Opponent'}: ${opponents[0].name}`:players.length?`Players: ${players.map(p=>p.name).join(' vs ')}`:'Game loading';
  lead.textContent=`${state.over?`Played at ${playedAt(game.startedAt)}`:`Loading screen at ${clock(game.startedAt)}`}${mine?' · You: ':''}`;
  if(mine){make('span',mine.name,lead,isBarcode(mine.name)?'barcode':'');lead.append(` (${region(mine.gateway)})`);}
  if(mine)btn('Not me',()=>void window.buddy.notMe(ref(mine)),lead,'live-undo').title='Marked as you by mistake? Press to take it back.';
  if(!players.length){make('p','Waiting for the loading screen to look up the players…',body,'muted');return;}
  if(!mine)make('p','Which player is you? Press "This is me" on your card once; the app remembers it.',body,'muted live-who');
  if(mine?.state==='error')make('p',`Your own profile could not be loaded${mine.retrying?' yet':''}, so your record against them may miss your other IDs.`,body,'muted');
  if(state.replaySaved){
   const over=make('p','The game is over and its replay is saved.',body,'live-after');
   btn('Open in Repalyzer',()=>void repalyzer('open-replay'),over,'button secondary').title='See your build, economy and what to fix, from your side of this game.';
  }
  for(const player of mine?opponents:players)body.append(card(player,!mine));
  // The scout card has the picture; without one it goes below the players, once they are there.
  if(!(mine&&state.scout)&&players.every(p=>p.state!=='loading'))addPicture(body);
 }

 // ---- The map's picture: the game saves it as the loading screen opens, so it is there at once or a moment later ----
 const PICTURE_TRIES=30;
 function wantPicture(hash){
  if(hash===pictureOf)return;
  pictureOf=hash;
  if(pictureUrl)URL.revokeObjectURL(pictureUrl);
  pictureUrl=null;
  if(hash)void loadPicture(hash,PICTURE_TRIES);
 }
 async function loadPicture(hash,tries){
  const bytes=await window.buddy.mapPicture(hash).catch(()=>null);
  if(hash!==pictureOf||pictureUrl)return;
  if(!bytes){if(tries>1)setTimeout(()=>{if(hash===pictureOf)void loadPicture(hash,tries-1);},1000);return;}
  pictureUrl=URL.createObjectURL(new Blob([bytes],{type:'image/bmp'}));
  draw();
 }
 function addPicture(parent,name){
  if(!pictureUrl)return;
  const picture=make('img',undefined,parent,'live-map');
  picture.src=pictureUrl;picture.alt=name?`Map: ${name}`:'The map of this game';picture.title=name||'';
 }

 function drawHow(){
  const you=make('p',state.you?.nickname?`You are ${state.you.nickname}.`:state.you?'The app knows which player is you.':'The app does not know yet which player is you.',body,'live-you');
  if(state.you?.id)btn('Change',()=>window.knownPlayers.edit(state.you.id),you,'live-undo live-add');
  else btn(state.you?'Change':'Set up',()=>window.setup.open(),you,state.you?'live-undo live-add':'button');
  if(state.options.repalyzer){
   const pair=make('p','Works best together with the Repalyzer, which helps you learn more about your own games.',body,'live-pair');
   btn(state.repalyzer.installed?'Open the Repalyzer':'Get the Repalyzer',()=>void repalyzer('open'),pair,'live-undo live-add');
  }
  const how=make('ul',undefined,body,'live-how');
  for(const line of [
   'Works for 1v1 ladder games. Your opponent comes with every ID on their Battle.net account, best rank first, for this season and last.',
   'Then their record, dodges and game lengths fill in, for this matchup and this map. Dodges and game lengths come from their ladder replays of the last 30 days; StarCraft deletes older ones.',
   'It only reads what StarCraft already saved on this PC (its browser cache) and looks up the history through StarCraft. The game is never touched.',
   'Of a replay, only the length and the players\' names are read, at low priority. Replays are not kept.',
  ])make('li',line,how);
 }

 function drawNotice(){
  notice.className='live-notice';
  if(!state.tracking)return;
  const {cache,connection}=state;
  const say=text=>{notice.classList.add('is-warning');make('p',text,notice);};
  if(connection.state==='disconnected')say(`${connection.title}. ${connection.detail}`);
  if(cache&&!cache.found)say(`StarCraft's browser cache was not found (${cache.folder}). It appears when StarCraft: Remastered starts.`);
  else if(cache?.stuck){
   say('StarCraft is not saving its loading screens this session, so games will not show up here. To fix it: close StarCraft: Remastered, press Repair cache, then start the game again. The old cache folder is renamed and kept, not deleted.');
   btn('Repair cache',()=>void window.buddy.repairCache(),notice);
  }
  if(state.repairNote)make('p',state.repairNote,notice,'live-repair-note');
 }

 function rankCell(row,stats,{isCurrent}){
  const cell=make('td',undefined,row);
  if(!stats){make('span','–',cell,'muted');return;}
  const games=stats.wins+stats.losses;
  if(!stats.bucket||!stats.rating){
   const u=make('span','Unranked',cell,'live-rank live-rank-none');
   u.title=`Fewer than 5 games${isCurrent?' this season':''}: StarCraft hides the rank until then.`;
   make('span',` ${record(stats.wins,stats.losses)}`,cell,'live-wl');
   return;
  }
  const letter=RANKS[stats.bucket]||'?';
  const badge=make('span',letter,cell,'live-rank');badge.dataset.rank=letter;
  make('span',` ${stats.rating}`,cell,'live-rating');
  make('span',` ${record(stats.wins,stats.losses)}`,cell,'live-wl').title=`${games} games`;
 }

 function card(player,askWho){
  const box=make('article',undefined,undefined,'live-card');box.dataset.key=playerKey(player);
  const head=make('div',undefined,box,'live-card-head');
  const who=make('div',undefined,head);
  const name=make('h2',player.name,who,'live-name');make('span',` ${region(player.gateway)}`,name,'live-region');
  const facts=make('div',undefined,who,'live-facts');
  for(const known of player.known)btn(known.uncertain?`Perhaps ${known.nickname}`:`Known Player: ${known.nickname}`,()=>window.knownPlayers.edit(known.id),facts,`live-known${known.uncertain?' uncertain':''}`).title=known.uncertain
   ?`Only the barcode ${known.via} tells, and someone else can have the same one on another server. Press to see or edit.`:`Recognized by the ID ${known.via}. Press to see or edit.`;
  const tag=player.profile?.battleTag,from=window.countryName(player.profile?.country);
  if(tag)make('span',`Battle.net: ${tag}`,facts,'live-tag');
  if(from)make('span',from,facts,'live-country').title='The country set on their Battle.net account.';
  const other=player.alsoKnownAs;
  if(other.length)make('p',`Also known as ${other.slice(0,12).join(', ')}${other.length>12?` and ${other.length-12} more`:''}`,who,'live-aka');
  for(const known of player.known)if(known.note)make('p',known.uncertain?`If this is ${known.nickname}: ${known.note}`:known.note,who,'live-note');
  if(player.state!=='loading'&&!player.known.some(known=>!known.uncertain))btn('Add to Known Players',()=>window.knownPlayers.add([player.name,...(player.profile?.accounts||[]).map(a=>a.toon)]),facts,'live-undo live-add');
  if(askWho)btn('This is me',()=>void window.buddy.thisIsMe(ref(player)),make('div',undefined,head,'live-card-side'));

  if(player.state==='loading'){make('p','Looking up their accounts…',box,'muted');return box;}
  if(player.state==='error'){make('p',`Their profile could not be loaded: ${player.error||'something unexpected went wrong'}.${player.retrying?' Trying again…':''}`,box,'error-text');return box;}
  const accounts=player.profile?.accounts||[];
  const isPlaying=a=>lower(a.toon)===lower(player.name)&&a.gateway===player.gateway;
  const active=accounts.filter(a=>a.best>0||a.gamesLastWeek>0||isPlaying(a)),rest=accounts.length-active.length;
  if(active.length)accountTable(box,player,active,isPlaying);
  else make('p','No ladder games this season or last on any ID of this Battle.net account.',box,'muted');
  const season=player.profile?.season;
  if(rest&&active.length)make('p',`${rest} more ${rest===1?'ID':'IDs'} on this Battle.net account had no ladder games in seasons ${season?`${season-1} and ${season}`:'this or last'}.`,box,'muted live-rest');
  if(!askWho&&state.scout)box.append(scoutSection(state.scout));
  return box;
 }

 function accountTable(box,player,active,isPlaying){
  const table=make('table',undefined,box,'live-accounts');
  const headRow=make('tr',undefined,make('thead',undefined,table));
  for(const [label,hint] of [['ID',''],['This season','Rank, rating and wins–losses this season'],['Last season','Final rank, rating and wins–losses last season'],['Peak','Highest rating of the two seasons, hidden ratings included'],['Games past week','Games played on this ID in the past week, as StarCraft counts them']]){const th=make('th',label,headRow);if(hint)th.title=hint;}
  const tbody=make('tbody',undefined,table);
  // A long list would push the scout card off the screen: the best IDs and the one in the game, the rest on request.
  const listed=allIds.has(playerKey(player))||active.length<=MAX_IDS+1?active:active.filter((a,i)=>i<MAX_IDS||isPlaying(a));
  for(const a of listed){
   const row=make('tr',undefined,tbody);
   const id=make('td',undefined,row,'live-id');make('span',a.toon,id,isBarcode(a.toon)?'barcode':'');make('span',` ${region(a.gateway)}`,id,'live-region');
   if(isPlaying(a)){row.className='is-playing';make('span','in this game',id,'live-playing');}
   rankCell(row,a.current,{isCurrent:true});
   rankCell(row,a.previous,{isCurrent:false});
   make('td',a.best?String(a.best):'–',row,'live-peak');
   make('td',a.gamesLastWeek?String(a.gamesLastWeek):'–',row,'live-week');
  }
  if(listed.length<active.length)btn(`Show ${active.length-listed.length} more IDs`,()=>{allIds.add(playerKey(player));draw();},box,'button ghost live-more');
 }

 // ---- Scout card: this matchup, this map ----
 const RACE_NAMES={P:'Protoss',T:'Terran',Z:'Zerg'};
 const total=t=>t?t.wins+t.losses:0;
 const percent=(part,whole)=>`${Math.round(100*part/whole)}%`;
 const plural=(n,word)=>`${n} ${word}${n===1?'':'s'}`;
 /** A dodge rate worth a warning. */
 const DODGE_MIN_GAMES=5,DODGE_WARN=.25;
 const dodgesOften=d=>Boolean(d)&&d.games>=DODGE_MIN_GAMES&&d.dodged/d.games>=DODGE_WARN;

 function scoutSection(c){
  const m=c.matchup,mu=`${m.them||'?'}v${m.me||'?'}`;
  const section=make('section',undefined,undefined,'live-scout');section.setAttribute('aria-label','Scouting');
  const top=make('div',undefined,section,'live-scout-top'),box=make('div',undefined,top,'live-scout-main');
  addPicture(top,c.map);
  const head=make('div',undefined,box,'live-scout-head');
  if(c.state==='history'&&!c.history.games){make('h3',c.map?`On ${c.map}`:'Scouting report',head);make('p','Reading their match history…',box,'muted live-progress');return section;}
  make('h3',c.map?`${mu} on ${c.map}`:mu,head);
  if(!m.confirmed&&m.them)make('span',`if they play ${RACE_NAMES[m.them]}, as usual`,head,'muted').title='The loading screen has not shown the races yet, or they do not tell who plays which.';
  if(!m.them)make('span','their race is not known, so all their races count',head,'muted');
  if(m.them&&!m.me&&m.confirmed)make('span','you play Random, so their games against every race count',head,'muted');
  if(c.offRace){
   const off=make('p',`Off-race: usually ${RACE_NAMES[c.offRace.usual]} (${percent(c.offRace.share,1)} of their games), playing ${RACE_NAMES[m.them]} now`,box,'live-offrace');
   off.title=`From ${c.offRace.games} ladder games on all their IDs.`;
  }
  if(c.state==='error'){make('p',`Their history could not be loaded: ${c.error||'something unexpected went wrong'}.${c.retrying?' Trying again…':''}`,box,'error-text');return section;}
  const facts=make('div',undefined,box,'live-scout-facts');
  const fact=(label,value,detail,cls)=>{const f=make('div',undefined,facts,`live-fact${cls?` ${cls}`:''}`);make('span',label,f,'live-fact-label');make('strong',value,f);if(detail)make('span',detail,f,'live-fact-detail');return f;};
  const tally=(label,t,none)=>fact(label,total(t)?record(t.wins,t.losses):none,total(t)?`${percent(t.wins,total(t))} won`:null).title='Their ladder games this season and last, on every ID, up to the latest 300 per ID and season. Dodged games count.';
  const loading=c.state==='history';

  // Dodges first: the one thing to know before the game starts.
  const d=c.dodge;
  if(d&&d.games){
   const high=dodgesOften(d);
   fact(high?`Often dodges ${mu}`:`Dodges ${mu}`,percent(d.dodged,d.games),`${d.dodged} of ${plural(d.games,'game')}`,high?'is-warning':'').title='Ladder games of the last 30 days in this matchup that ended within 2 minutes without a win for them.';
  }else fact(`Dodges ${mu}`,c.state==='done'?'–':'…',c.state==='done'?c.missing.replays?'their replays could not be read':'no games in the last 30 days':null);
  tally(`Their ${mu}`,c.history.matchup,loading?'…':'No games');
  if(c.map)tally('On this map',c.history.map,loading?'…':'No games');
  if(c.you){
   const y=c.you,parts=[total(y.matchup)?`${record(y.matchup.wins,y.matchup.losses)} in this matchup`:null,total(y.map)?`${record(y.map.wins,y.map.losses)} on this map`:null].filter(Boolean);
   fact('You against them',record(y.all.wins,y.all.losses),parts.join(' · ')).title=`Ladder games against any of their IDs (${y.names.join(', ')}), on any of yours.`;
  }
  // Other matchups: only a warning, and only when there is something to warn about.
  const avoided=(c.dodgeElsewhere||[]).filter(dodgesOften);
  if(avoided.length){
   const p=make('p',`${dodgesOften(d)?'Also':'Often'} dodges ${avoided.map(o=>`${o.them}v${o.foe} (${percent(o.dodged,o.games)})`).join(', ')}. Their rank may be lower than their level.`,box,'live-dodge-note');
   p.title=`Ladder games of the last 30 days that ended within 2 minutes without a win for them: ${avoided.map(o=>`${o.them}v${o.foe} ${o.dodged} of ${o.games}`).join(', ')}. They count as losses.`;
  }
  const l=c.length;
  if(l&&total(l.early)+total(l.mid)+total(l.late)){
   const bands=[['under 8 min',l.early],['8–15 min',l.mid],['over 15 min',l.late]].filter(([,t])=>total(t)).map(([name,t])=>`${name} ${record(t.wins,t.losses)}`).join(' · ');
   const p=make('p',undefined,box,'live-length');
   if(l.leans)make('strong',l.leans==='early'?'Stronger early. ':'Stronger late. ',p);
   p.append(`Games they played out: ${bands}`);
   p.title='Wins–losses by game length in this matchup, last 30 days, without dodged games.';
  }

  // Unknown is not the same as none.
  const lost=c.missing,parts=[lost.history?plural(lost.history,'page')+' of their history':null,lost.replays&&c.state==='done'?plural(lost.replays,'replay'):null].filter(Boolean);
  if(parts.length)make('p',`These numbers are incomplete: ${parts.join(' and ')} could not be read.`,section,'live-missing');
  if(c.state!=='done')make('p',loading?'Reading their match history…':c.progress.left?`Reading replays: ${c.progress.read} read, ${c.progress.left} to go`:'Reading replays…',section,'muted live-progress');
  make('p','Records cover this season and last. Dodges and game lengths come from ladder replays, which StarCraft deletes after 30 days.',section,'muted live-source');
  return section;
 }
})();
