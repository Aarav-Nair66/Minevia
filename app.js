const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const MODES = ["Fireball Fight","Bedfight","Side Rush","Cross Map","Block Fight"];
const MODE_META = {
 "Fireball Fight":["✹","Explosive movement","linear-gradient(135deg,#8f3a2f,#e67b50)"],
 "Bedfight":["▰","Precision and pressure","linear-gradient(135deg,#315a73,#56a3b8)"],
 "Side Rush":["➜","Fast lane control","linear-gradient(135deg,#68427b,#ba6eaa)"],
 "Cross Map":["⌖","Long-range map control","linear-gradient(135deg,#3e5e4b,#7eae78)"],
 "Block Fight":["▦","Classic block PvP","linear-gradient(135deg,#805a36,#d0a35d)"]
};
const socket = io();
let me = null, authMode = "login", activeRoom = null, currentTab = "overview", leaderboardCache = [];
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function api(url,opts={}) {
 const res=await fetch(url,{credentials:"same-origin",headers:{"Content-Type":"application/json",...(opts.headers||{})},...opts});
 const data=await res.json().catch(()=>({}));
 if(!res.ok)throw new Error(data.error||"Something went wrong.");
 return data;
}
function toast(msg){const el=$("#toast");el.textContent=msg;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2800);}
function showView(name){
 $$(".view").forEach(v=>v.classList.add("hidden"));
 const el=$("#"+name+"View");if(el)el.classList.remove("hidden");
 window.scrollTo({top:0,behavior:"smooth"});
 if(name==="leaderboard")loadLeaderboard();
 if(name==="results")loadResults();
 if(name==="announcements")loadAnnouncements();
 if(name==="app")openTab(currentTab);
}
function openAuth(mode="login"){authMode=mode;$("#authModal").classList.remove("hidden");updateAuthForm();}
function closeAuth(){$("#authModal").classList.add("hidden");}
function updateAuthForm(){
 $$(".auth-switch button").forEach(b=>b.classList.toggle("active",b.dataset.auth===authMode));
 $("#authTitle").textContent=authMode==="login"?"Sign in.":"Create your account.";
 $("#authSubtitle").textContent=authMode==="login"?"Welcome back to the arena.":"Start your Minevia player profile.";
 $("#registerFields").classList.toggle("hidden",authMode!=="register");
 $("#passwordLabel").querySelector("input").autocomplete=authMode==="login"?"current-password":"new-password";
}
function renderModes(){
 $("#modeCards").innerHTML=MODES.map(m=>{const [icon,desc,bg]=MODE_META[m];return `<article class="mode-card"><div class="mode-art" style="background:${bg}">${icon}</div><h3>${m}</h3><small>${desc}</small></article>`}).join("");
 $("#authMode").innerHTML=MODES.map(m=>`<option>${m}</option>`).join("");
}
function setUser(user){
 me=user;
 $("#userChip").classList.toggle("hidden",!me);
 $("#userChip").textContent=me?me.ign:"";
 $("#authButton").textContent=me?"Dashboard":"Sign in";
 $("#staffSide").classList.toggle("hidden",!me||!["tester","moderator","owner"].includes(me.role));
 $("#sideIgn").textContent=me?.ign||"Player";$("#sideRole").textContent=(me?.role||"PLAYER").toUpperCase();$("#sideAvatar").textContent=(me?.ign||"?").slice(0,1).toUpperCase();
 $("#welcomeIgn").textContent=me?.ign||"player";
 if(me)showView("app");else showView("home");
}
async function refreshMe(){try{const d=await api("/api/me");if(d.user)setUser(d.user);}catch(e){}}
function tierChip(t){return `<span class="tier-chip">${esc(t)}</span>`;}
async function loadLeaderboard(){
 try{const d=await api("/api/leaderboard");leaderboardCache=d.players;
 $("#leaderboardRows").innerHTML=d.players.map(p=>`<tr><td class="rank-num">#${p.rank}</td><td><button class="player-link" data-profile="${esc(p.ign)}">${esc(p.ign)}</button>${p.role!=="player"?` <span class="tag">${esc(p.role)}</span>`:""}</td><td>${esc(p.region)}</td><td>${Object.entries(p.perMode).map(([m,v])=>tierChip(v.tier)).join("")||"—"}</td><td class="points">${p.total}</td></tr>`).join("")||`<tr><td colspan="5" class="empty-state">No completed tests yet. Be the first.</td></tr>`;
 }catch(e){toast(e.message);}
}
async function loadProfile(ign){
 try{const d=await api("/api/profile/"+encodeURIComponent(ign));const p=d.profile;
 $("#profileContent").innerHTML=`<div class="page-heading"><div class="eyebrow">PLAYER PROFILE</div><h1>Player <span>profile.</span></h1></div>
 <div class="profile-hero"><div class="profile-avatar">${esc(p.ign.slice(0,1).toUpperCase())}</div><div><h1>${esc(p.ign)}</h1><p>${esc(p.region)} · ${esc(p.role)} · Rank: ${d.rank?"#"+d.rank:"Unranked"} · First tested: ${p.first_test_at?new Date(p.first_test_at+"Z").toLocaleDateString():"Not tested yet"}</p></div></div>
 <div class="profile-grid"><div class="panel"><h2>Current tiers</h2>${Object.entries(d.currentTiers||{}).map(([m,v])=>`<div class="profile-mode"><span>${esc(m)}</span><b>${esc(v.tier)} <small class="muted">(${v.points} pts)</small></b></div>`).join("")||`<p class="muted">No active tiers yet.</p>`}</div><div class="panel"><h2>Tier history</h2>${d.history.length?d.history.map(h=>`<div class="profile-mode"><span>${esc(h.mode)} · ${esc(h.date.slice(0,10))}</span><b>${esc(h.tier)} <small class="muted">(${h.points} pts)</small></b></div>`).join(""):`<p class="muted">No tests recorded.</p>`}</div><div class="panel"><h2>Recent evaluations</h2>${d.history.slice(0,8).map(h=>`<div class="profile-mode"><span>${esc(h.mode)}<small class="muted"> · ${esc(h.tester)}</small></span><b>${esc(h.effectiveTier)}</b></div>`).join("")||`<p class="muted">No results yet.</p>`}</div></div>`;
 showView("profile");
 }catch(e){toast(e.message);}
}
async function loadResults(){
 const d=await api("/api/results");
 $("#resultsList").innerHTML=d.results.map(r=>`<article class="result-card"><div><h3><button class="player-link" data-profile="${esc(r.player_ign)}">${esc(r.player_ign)}</button> <span class="muted">· ${esc(r.mode)}</span></h3><div class="muted">Tested by ${esc(r.tester_ign)} · ${esc(r.created_at.slice(0,10))}</div><p class="muted">${esc(r.remarks||"No remarks provided.")}</p></div><div>${tierChip(r.tier)} <b class="points">${r.points} pts</b></div></article>`).join("")||`<div class="empty-state">No results published yet.</div>`;
}
async function loadAnnouncements(){
 const d=await api("/api/announcements");
 $("#announcementList").innerHTML=d.announcements.map(a=>`<article class="announcement-card"><h3>${esc(a.title)}</h3><p class="muted">${esc(a.body)}</p><small class="muted">Posted by ${esc(a.author)} · ${esc(a.created_at.slice(0,10))}</small></article>`).join("")||`<div class="empty-state">No announcements yet.</div>`;
 $("#announcementComposer").classList.toggle("hidden",me?.role!=="owner");
 if(me?.role==="owner")$("#announcementComposer").innerHTML=`<h2>Publish announcement</h2><form id="announceForm" class="form-stack"><label>Title<input name="title" required></label><label>Message<textarea name="body" rows="4" required></textarea></label><button class="btn btn-primary">Publish</button></form>`;
}
async function loadDashboard(){
 const [lb,ann,queues]=await Promise.all([api("/api/leaderboard"),api("/api/announcements"),api("/api/my-queues")]);
 const meRow=lb.players.find(p=>p.id===me.id);
 $("#dashboardStats").innerHTML=`<div class="stat-card"><small>LEADERBOARD RANK</small><strong>${meRow?"#"+meRow.rank:"—"}</strong></div><div class="stat-card"><small>TOTAL POINTS</small><strong>${meRow?.total||0}</strong></div><div class="stat-card"><small>ACTIVE QUEUES</small><strong>${queues.queue.length}</strong></div>`;
 $("#myTiers").innerHTML=MODES.map(m=>`<div class="tier-row"><span>${m}</span><b class="tier-value">${meRow?.perMode?.[m]?.tier||"UNRANKED"}</b></div>`).join("");
 const a=ann.announcements[0];$("#latestAnnouncement").innerHTML=a?`<b>${esc(a.title)}</b>${esc(a.body)}<div class="muted" style="margin-top:10px">${a.created_at.slice(0,10)}</div>`:`<span class="muted">No announcements have been posted.</span>`;
}
function openTab(tab){
 currentTab=tab;$$(".tab-content").forEach(x=>x.classList.add("hidden"));$("#tab-"+tab)?.classList.remove("hidden");
 $$(".side-link[data-tab]").forEach(b=>b.classList.toggle("active",b.dataset.tab===tab));
 if(tab==="overview")loadDashboard();if(tab==="queue")loadQueue();if(tab==="rooms")loadRooms();if(tab==="general")loadChat("general","generalChat");if(tab==="support")loadTickets();if(tab==="tester")loadTester();if(tab==="moderation")loadModeration();
}
async function loadQueue(){
 if(!me||!["tester","moderator","owner"].includes(me.role)){const d=await api("/api/my-queues");$("#queueContent").innerHTML=`<div class="panel"><h2>Your queue status</h2><form id="joinQueueForm" class="inline-form"><select name="mode">${MODES.map(m=>`<option>${m}</option>`).join("")}</select><button class="btn btn-primary">Join another queue</button></form>${d.queue.map(q=>`<div class="queue-entry"><div class="grow"><b>${esc(q.mode)}</b><small>Waiting for a tester</small></div><button class="btn btn-outline" data-leave="${esc(q.mode)}">Leave</button></div>`).join("")||`<div class="queue-empty">You are not in a queue.</div>`}<p class="muted">${d.cooldownUntil?"Global cooldown ends "+new Date(d.cooldownUntil).toLocaleString():"You can join multiple queues. Completing one test starts the same 20-day cooldown for every mode."}</p></div>`;return;}
 const d=await api("/api/queue");
 $("#queueContent").innerHTML=MODES.map(m=>`<div class="queue-group"><h3>${m} <span class="online-count">· ${d.onlineTesters.filter(t=>t.modes.includes(m)||t.role==="owner"||t.role==="moderator").length} staff online</span></h3>${d.queue.filter(q=>q.mode===m).map(q=>`<div class="queue-entry"><div class="avatar">${esc(q.ign.slice(0,1))}</div><div class="grow"><b><button class="player-link" data-profile="${esc(q.ign)}">${esc(q.ign)}</button></b><small>${esc(q.region)} · waiting since ${esc(q.created_at.slice(11,16))}</small></div><button class="btn btn-primary" data-accept="${q.user_id}" data-mode="${esc(m)}">Accept test</button></div>`).join("")||`<div class="queue-empty">No players waiting in this mode.</div>`}</div>`).join("");
}
async function loadRooms(){
 const d=await api("/api/rooms");
 $("#roomsContent").innerHTML=d.rooms.map(r=>`<div class="room-card"><div><h3>${esc(r.mode)} · ${esc(r.player_ign)}</h3><div class="muted">Tester: ${esc(r.tester_ign)} · Room #${r.id} · ${esc(r.status)}</div></div><button class="btn btn-outline" data-openroom="${r.id}" ${r.status==="closed"?"disabled":""}>Open room</button></div>`).join("")||`<div class="empty-state">No test rooms yet.</div>`;
}
async function loadChat(room,containerId){
 const d=await api("/api/chat/"+encodeURIComponent(room));
 const el=$("#"+containerId);
 el.innerHTML=`<div class="chat-messages" id="messages-${containerId}">${d.messages.map(messageHtml).join("")}</div><form class="chat-compose" id="chatForm-${containerId}"><input name="body" placeholder="Message... Use @IGN to mention someone" maxlength="1500"><input type="file" name="image" accept="image/*" style="max-width:115px;font-size:10px"><button>Send</button></form>`;
 const form=$("#chatForm-"+containerId);form.onsubmit=async e=>{e.preventDefault();let imageUrl=null;const f=form.image.files[0];if(f){const fd=new FormData();fd.append("image",f);const up=await fetch("/api/upload",{method:"POST",body:fd});const ud=await up.json();if(!up.ok)return toast(ud.error);imageUrl=ud.url;}socket.emit("chat:message",{room,body:form.body.value,imageUrl});form.body.value="";form.image.value="";};
 socket.emit("chat:join",{room});
}
function messageHtml(m){return `<div class="chat-message"><b>${esc(m.ign)}</b><small>${esc((m.createdAt||m.created_at||"").slice(11,16))}</small><div>${esc(m.body||"").replace(/@([A-Za-z0-9_]{3,16})/g,'<span class="tag">@$1</span>')}</div>${m.imageUrl||m.image_url?`<img src="${esc(m.imageUrl||m.image_url)}" alt="Uploaded image">`:""}</div>`;}
socket.on("chat:message",m=>{
 const id=m.room==="general"?"messages-generalChat":`messages-room-${activeRoom}`;
 const el=$("#"+id);if(el){el.insertAdjacentHTML("beforeend",messageHtml(m));el.scrollTop=el.scrollHeight;}
});
async function openRoom(id){
 activeRoom=id;const d=await api("/api/rooms");const r=d.rooms.find(x=>x.id===Number(id));if(!r)return;
 const box=document.createElement("div");box.className="modal";box.id="roomModal";
 box.innerHTML=`<div class="modal-backdrop"></div><div class="modal-card" style="width:min(100%,760px)"><button class="modal-close" id="closeRoom">×</button><div class="eyebrow">PRIVATE TEST ROOM · ${esc(r.mode)}</div><h2>${esc(r.player_ign)} <span class="muted">×</span> ${esc(r.tester_ign)}</h2><div id="roomChat" class="chat-box" style="margin-top:18px;height:380px"></div>${me.role==="tester"||me.role==="owner"?`<form id="completeForm" class="form-stack"><label>Final tier<select name="tier">${["F","D-","D+","C-","C+","B-","B+","A-","A+","S-","S+"].map(t=>`<option>${t}</option>`).join("")}</select></label><label>Tester remarks<textarea name="remarks" rows="2" maxlength="1500"></textarea></label><button class="btn btn-primary">Complete test & publish result</button></form>`:""}</div>`;
 document.body.appendChild(box);$("#closeRoom").onclick=()=>box.remove();
 await loadChat("test:"+id,"roomChat");
 if($("#completeForm"))$("#completeForm").onsubmit=async e=>{e.preventDefault();try{const f=new FormData(e.target);await api("/api/tests/complete",{method:"POST",body:JSON.stringify({roomId:id,tier:f.get("tier"),remarks:f.get("remarks")})});toast("Test completed. Global cooldown started.");box.remove();loadRooms();}catch(err){toast(err.message);}};
}
async function loadTickets(){
 const d=await api("/api/tickets");$("#ticketList").innerHTML=d.tickets.map(t=>`<div class="ticket-card"><h3>#${t.id} · ${esc(t.subject)}</h3><div class="muted">${esc(t.category)} · ${esc(t.status)} ${t.ign?"· "+esc(t.ign):""}</div><p class="muted">${esc(t.body)}</p>${t.status==="open"?`<button class="btn btn-outline" data-closeticket="${t.id}">Close ticket</button>`:""}</div>`).join("")||`<div class="empty-state">No tickets yet.</div>`;
}
async function loadTester(){
 if(!["tester","owner","moderator"].includes(me.role)){openTab("overview");return;}
 const d=await api("/api/queue").catch(()=>({queue:[],onlineTesters:[]}));
 const modes=me.role==="owner"||me.role==="moderator"?MODES:me.testerModes;
 $("#testerContent").innerHTML=`<div class="panel"><div class="panel-top"><h2>Your assigned modes</h2><small>${modes.join(" · ")||"No modes assigned"}</small></div><p class="muted">Complete at least 10 tests in each completed calendar month to retain tester status. Owners are exempt. You can also queue as a player in an assigned mode.</p><form id="joinQueueForm" class="inline-form"><select name="mode">${modes.map(m=>`<option>${m}</option>`).join("")}</select><button class="btn btn-outline">Join as player</button></form>${modes.map(m=>`<div class="queue-group"><h3>${m}</h3>${d.queue.filter(q=>q.mode===m).map(q=>`<div class="queue-entry"><div class="grow"><b>${esc(q.ign)}</b><small>${esc(q.region)}</small></div><button class="btn btn-primary" data-accept="${q.user_id}" data-mode="${esc(m)}">Accept</button></div>`).join("")||`<div class="queue-empty">No players waiting.</div>`}</div>`).join("")}</div>`;
}
async function loadModeration(){
 if(me.role!=="owner"&&me.role!=="moderator"){openTab("overview");return;}
 const d=await api("/api/mod/users").catch(e=>({users:[],roles:[]}));
 $("#moderationContent").innerHTML=`<div class="two-col"><div class="panel"><h2>Player & staff management</h2><div id="staffUsers">${d.users.map(u=>`<div class="staff-user"><div><b><button class="player-link" data-profile="${esc(u.ign)}">${esc(u.ign)}</button></b><small>${esc(u.region)} · ${esc(u.role)} ${u.banned?"· BANNED":""}</small></div>${me.role==="owner"?`<select data-roleuser="${u.id}"><option value="player">Player</option><option value="tester">Tester</option><option value="moderator">Moderator</option><option value="owner">Owner</option>${d.roles.map(r=>`<option value="custom:${r.id}">${esc(r.tag)} · ${esc(r.name)}</option>`).join("")}</select>`:""}</div>`).join("")}</div></div><div class="panel"><h2>Custom roles</h2><p class="muted">Custom permissions cannot grant owner status or owner-only controls.</p><form id="roleForm" class="form-stack"><label>Role name<input name="name" required placeholder="Senior Helper"></label><label>Tag<input name="tag" required maxlength="12" placeholder="HELPER"></label><div class="permission-list">${["view_queue","accept_tests","complete_tests","view_tickets","close_tickets","moderate_chat","mute_users","ban_users"].map(p=>`<label><input type="checkbox" value="${p}"> ${p.replaceAll("_"," ")}</label>`).join("")}</div><button class="btn btn-primary">Create custom role</button></form><div class="muted" style="margin-top:14px">${d.roles.map(r=>`<div>${esc(r.tag)} · ${esc(r.name)}</div>`).join("")}</div></div></div>
 <div class="panel" style="margin-top:15px"><h2>Owner announcements</h2><p class="muted">Only owners can publish or edit public announcements.</p><button class="btn btn-outline" id="goAnnouncements">Open announcements</button></div>`;
 if(me.role==="owner")$$("[data-roleuser]").forEach(s=>{const u=d.users.find(x=>x.id===Number(s.dataset.roleuser));s.value=u.role;s.onchange=async()=>{const choice=s.value;const custom=choice.startsWith("custom:");const role=custom?"custom":choice;const modes=role==="tester"?prompt("Enter assigned modes separated by commas (e.g. Bedfight,Fireball Fight):","Bedfight"):[];try{await api("/api/mod/user/"+u.id+"/role",{method:"POST",body:JSON.stringify({role,customRoleId:custom?Number(choice.split(":")[1]):null,modes:Array.isArray(modes)?modes:modes?modes.split(",").map(x=>x.trim()):[]})});toast("Role updated.");}catch(e){toast(e.message);s.value=u.role;}};});
}
document.addEventListener("click",async e=>{
 const v=e.target.closest("[data-view]");if(v){e.preventDefault();showView(v.dataset.view);return;}
 const t=e.target.closest("[data-tab]");if(t){openTab(t.dataset.tab);return;}
 const p=e.target.closest("[data-profile]");if(p){loadProfile(p.dataset.profile);return;}
 const a=e.target.closest("[data-accept]");if(a){try{const d=await api("/api/tests/accept",{method:"POST",body:JSON.stringify({playerId:Number(a.dataset.accept),mode:a.dataset.mode})});toast("Test accepted.");openRoom(d.roomId);}catch(err){toast(err.message);}return;}
 const l=e.target.closest("[data-leave]");if(l){try{await api("/api/queue/leave",{method:"POST",body:JSON.stringify({mode:l.dataset.leave})});toast("Left queue.");loadQueue();}catch(err){toast(err.message);}return;}
 const r=e.target.closest("[data-openroom]");if(r){openRoom(r.dataset.openroom);return;}
 const c=e.target.closest("[data-closeticket]");if(c){try{await api("/api/tickets/"+c.dataset.closeticket+"/close",{method:"POST"});loadTickets();toast("Ticket closed.");}catch(err){toast(err.message);}return;}
 if(e.target.id==="goAnnouncements")showView("announcements");
});
$("#authButton").onclick=()=>me?showView("app"):openAuth();
$("#heroJoin").onclick=()=>me?openTab("queue"):openAuth("register");
$("#quickTest").onclick=()=>openTab("queue");
$("#closeAuth").onclick=closeAuth;$(".modal-backdrop")?.addEventListener("click",closeAuth);
$$(".auth-switch button").forEach(b=>b.onclick=()=>{authMode=b.dataset.auth;updateAuthForm();});
$("#authForm").onsubmit=async e=>{
 e.preventDefault();const f=new FormData(e.target);const payload={ign:f.get("ign"),password:f.get("password")};
 if(authMode==="register"){payload.region=f.get("region");payload.mode=f.get("mode");}
 else payload.mode=f.get("mode");
 try{const d=await api("/api/"+authMode,{method:"POST",body:JSON.stringify(payload)});setUser(d.user);closeAuth();toast(d.message||"Welcome to Minevia.");}catch(err){toast(err.message);}
};
$("#logoutButton").onclick=async()=>{await api("/api/logout",{method:"POST"});setUser(null);toast("Signed out.");};
$("#ticketForm").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);try{await api("/api/tickets",{method:"POST",body:JSON.stringify({category:f.get("category"),subject:f.get("subject"),body:f.get("body")})});e.target.reset();loadTickets();toast("Ticket submitted.");}catch(err){toast(err.message);}};
document.addEventListener("submit",async e=>{
 if(e.target.id==="joinQueueForm"){e.preventDefault();const f=new FormData(e.target);try{await api("/api/queue/join",{method:"POST",body:JSON.stringify({mode:f.get("mode")})});toast("Joined queue.");loadQueue();}catch(err){toast(err.message);}}
 if(e.target.id==="announceForm"){e.preventDefault();const f=new FormData(e.target);try{await api("/api/announcements",{method:"POST",body:JSON.stringify({title:f.get("title"),body:f.get("body")})});toast("Announcement published.");loadAnnouncements();}catch(err){toast(err.message);}}
 if(e.target.id==="roleForm"){e.preventDefault();const checks=[...e.target.querySelectorAll("input[type=checkbox]:checked")].map(x=>x.value);const f=new FormData(e.target);try{await api("/api/mod/roles",{method:"POST",body:JSON.stringify({name:f.get("name"),tag:f.get("tag"),permissions:checks})});toast("Custom role created.");loadModeration();}catch(err){toast(err.message);}}
});
socket.on("queue:update",()=>{if(currentTab==="queue")loadQueue();if(currentTab==="tester")loadTester();});
socket.on("results:update",()=>{if(currentTab==="overview")loadDashboard();if($("#resultsView")&&!$("#resultsView").classList.contains("hidden"))loadResults();if(!$("#leaderboardView").classList.contains("hidden"))loadLeaderboard();});
socket.on("announcement:update",()=>{if(currentTab==="overview")loadDashboard();});
socket.on("tickets:update",()=>{if(currentTab==="support")loadTickets();if(currentTab==="moderation")loadModeration();});
socket.on("presence:update",()=>{if(currentTab==="queue")loadQueue();});
renderModes();$("#year").textContent=new Date().getFullYear();refreshMe();
