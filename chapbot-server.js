const express = require('express');
const cors = require('cors');
const axios = require('axios');
const crypto = require('crypto');
const { JsonDB, Config } = require('node-json-db');

const app = express();
const port = 3000;

const OFFICE_CODE = "N10";
const SCHOOL_CODE = "8140270";

const db = new JsonDB(new Config("school_data", true, true, '/'));

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static('public'));

const hashPassword = (password) => crypto.createHash('sha256').update(password).digest('hex');
function normalizeName(name) {
  if (!name) return "";
  let clean = name.replace(/\s/g, '');
  if (!clean.endsWith("반")) clean += "반";
  return clean;
}

// 🔔 알림 전송 함수 (내부용)
async function sendNotification(targetUserId, type, message) {
  const notif = {
    id: crypto.randomUUID(),
    type, // 'principal' or 'notice'
    message,
    isRead: false,
    created_at: new Date()
  };
  // 유저별 알림함에 저장 (/notifications/유저아이디)
  try { await db.push(`/notifications/${targetUserId}[]`, notif); }
  catch { await db.push(`/notifications/${targetUserId}`, [notif]); }
}

/* 1. 인증 & 설정 (수정됨) */
app.post('/api/user/signup', async (req, res) => {
  const { userId, password } = req.body;
  if (!userId || !password) return res.json({ success: false, message: "입력 필요" });
  let users = []; try{users=await db.getData("/users")}catch{users=[]}
  if(users.find(u=>u.userId===userId)) return res.json({success:false, message:"이미 있는 아이디"});
  // user 객체에 myClass 필드 추가 (초기엔 null)
  users.push({ userId, passwordHash: hashPassword(password), myClass: null });
  await db.push("/users", users); res.json({ success: true, message: "가입 완료" });
});

app.post('/api/user/login', async (req, res) => {
  const { userId, password } = req.body;
  let users = []; try{users=await db.getData("/users")}catch{users=[]}
  const u = users.find(u => u.userId === userId);
  if (!u || u.passwordHash !== hashPassword(password)) return res.json({ success: false, message: "로그인 실패" });
  // 로그인 시 내 반 정보도 같이 리턴
  res.json({ success: true, userId: u.userId, myClass: u.myClass || "" });
});

// ⚙️ [NEW] 설정: 비밀번호 변경 & 내 반 설정
app.post('/api/user/settings/update', async (req, res) => {
  const { userId, currentPassword, newPassword, myClass } = req.body;
  let users = await db.getData("/users");
  const idx = users.findIndex(u => u.userId === userId);
  
  if (idx === -1) return res.json({ success: false, message: "유저 없음" });
  if (users[idx].passwordHash !== hashPassword(currentPassword)) return res.json({ success: false, message: "현재 비번 틀림" });

  // 정보 업데이트
  if (newPassword) users[idx].passwordHash = hashPassword(newPassword);
  if (myClass) users[idx].myClass = normalizeName(myClass);

  await db.push("/users", users);
  res.json({ success: true, message: "설정 저장 완료" });
});

/* 2. 알림판 (반 등록/비번변경) */
app.post('/api/auth/register', async (req, res) => {
  const { className, password } = req.body;
  const n = normalizeName(className);
  try { await db.getData(`/classes/${n}`); return res.json({ success: false, message: "이미 등록된 반" }); }
  catch { await db.push(`/classes/${n}`, { password: hashPassword(password), tasks: [] }); res.json({ success: true, message: "등록 완료" }); }
});

app.post('/api/auth/change-password', async (req, res) => {
  const { className, currentPassword, newPassword } = req.body;
  const n = normalizeName(className);
  try {
    const d = await db.getData(`/classes/${n}`);
    if (d.password !== hashPassword(currentPassword)) return res.json({ success: false, message: "비번 틀림" });
    await db.push(`/classes/${n}/password`, hashPassword(newPassword));
    res.json({ success: true, message: "변경 완료" });
  } catch { res.json({ success: false, message: "반 없음" }); }
});

// 🔔 [UPDATE] 반장이 공지 올리면 -> 해당 반 학생들에게 알림
app.post('/api/tasks/add', async (req, res) => {
  const { className, password, content, date, notifyBefore } = req.body;
  const n = normalizeName(className);
  try {
    const d = await db.getData(`/classes/${n}`);
    if (d.password !== hashPassword(password)) return res.json({ success: false, message: "비번 틀림" });
    
    // 공지 저장
    d.tasks.unshift({ content, date, notifyBefore: parseInt(notifyBefore)||2, created_at: new Date() });
    await db.push(`/classes/${n}/tasks`, d.tasks);

    // [알림 로직] 이 반(myClass)을 가진 모든 유저 찾기
    const allUsers = await db.getData("/users");
    const targets = allUsers.filter(u => u.myClass === n);
    for (const u of targets) {
      await sendNotification(u.userId, 'notice', `📢 [${n}] 새 알림: ${content}`);
    }

    res.json({ success: true });
  } catch { res.json({ success: false, message: "반 없음" }); }
});

app.post('/api/tasks/view', async (req, res) => {
  try { res.json({ success: true, tasks: await db.getData(`/classes/${normalizeName(req.body.className)}/tasks`) }); }
  catch { res.json({ success: false, tasks: [] }); }
});

app.post('/api/tasks/delete', async (req, res) => {
  const { className, password, index } = req.body;
  const n = normalizeName(className);
  try {
    const d = await db.getData(`/classes/${n}`);
    if (d.password !== hashPassword(password)) return res.json({ success: false, message: "비번 틀림" });
    d.tasks.splice(index, 1); await db.push(`/classes/${n}/tasks`, d.tasks); res.json({ success: true });
  } catch { res.json({ success: false, message: "오류" }); }
});

/* 3. 커뮤니티 */
app.post('/api/procommunity/post', async(req,res)=>{
  const p={id:crypto.randomUUID(),...req.body, created_at:new Date(), views:0, likes:0, dislikes:0, comments:[]};
  try{await db.push("/procommunity/posts[]",p)}catch{await db.push("/procommunity/posts",[p])} res.json({success:true});
});
app.get('/api/procommunity/list', async(req,res)=>{try{res.json({success:true,posts:await db.getData("/procommunity/posts")})}catch{res.json({success:true,posts:[]})}});
app.get('/api/procommunity/popular', async(req,res)=>{try{let p=await db.getData("/procommunity/posts"); p.sort((a,b)=>(b.likes+b.views)-(a.likes+a.views)); res.json({success:true,posts:p.slice(0,20)})}catch{res.json({success:true,posts:[]})}});
app.post('/api/procommunity/view', async(req,res)=>{ try{ let p=await db.getData("/procommunity/posts"); const i=p.findIndex(x=>x.id===req.body.postId); if(i>=0){p[i].views++; await db.push("/procommunity/posts",p); res.json({success:true});} }catch{res.json({success:false})} });
app.post('/api/procommunity/like', async(req,res)=>{ try{ let p=await db.getData("/procommunity/posts"); const i=p.findIndex(x=>x.id===req.body.postId); if(i>=0){p[i].likes++; await db.push("/procommunity/posts",p); res.json({success:true});} }catch{res.json({success:false})} });
app.post('/api/procommunity/dislike', async(req,res)=>{ try{ let p=await db.getData("/procommunity/posts"); const i=p.findIndex(x=>x.id===req.body.postId); if(i>=0){p[i].dislikes++; await db.push("/procommunity/posts",p); res.json({success:true});} }catch{res.json({success:false})} });
app.post('/api/procommunity/comment', async(req,res)=>{ try{ let p=await db.getData("/procommunity/posts"); const i=p.findIndex(x=>x.id===req.body.postId); if(i>=0){p[i].comments.push({content:req.body.content, authorId:req.body.authorId, created_at:new Date()}); await db.push("/procommunity/posts",p); res.json({success:true});} }catch{res.json({success:false})} });
app.post('/api/procommunity/delete', async(req,res)=>{ try{ let p=await db.getData("/procommunity/posts"); p=p.filter(x=>x.id!==req.body.postId); await db.push("/procommunity/posts",p); res.json({success:true}); }catch{res.json({success:false})} });

/* 4. 교장 상담 */
async function getPrPw() { try{return await db.getData("/principal/admin/password")}catch{return null} }
app.get('/api/principal/has-password', async(req,res)=>{ res.json({success:true, hasPassword:!!(await getPrPw())}) });
app.post('/api/principal/set-password', async(req,res)=>{ 
  if(await getPrPw()) return res.json({success:false, message:"이미 설정됨"});
  await db.push("/principal/admin/password", hashPassword(req.body.newPassword)); res.json({success:true});
});
app.get('/api/principal/list', async(req,res)=>{try{res.json({success:true,questions:(await db.getData("/principal/questions")).filter(q=>q.isPublic)})}catch{res.json({success:true,questions:[]})}});
app.post('/api/principal/my', async(req,res)=>{try{const all=await db.getData("/principal/questions"); res.json({success:true,questions:all.filter(q=>req.body.ids.includes(q.id))})}catch{res.json({success:true,questions:[]})}});

// 🔔 [UPDATE] 질문 등록 시 작성자 ID(authorId)도 저장해야 알림 가능
app.post('/api/principal/ask', async(req,res)=>{
  const { title, content, isPublic, authorId } = req.body; // authorId 추가됨
  const q={id:crypto.randomUUID(), title, content, isPublic, authorId, created_at:new Date(), answer:null};
  try{await db.push("/principal/questions[]",q); res.json({success:true, id:q.id});}catch{await db.push("/principal/questions",[q]); res.json({success:true, id:q.id});}
});

// 🔔 [UPDATE] 교장이 답변 달면 -> 질문자에게 알림
app.post('/api/principal/answer', async(req,res)=>{
  const pw=await getPrPw(); if(!pw || pw!==hashPassword(req.body.adminPassword)) return res.json({success:false, message:"비번 틀림"});
  let all=await db.getData("/principal/questions"); const idx=all.findIndex(x=>x.id===req.body.questionId);
  
  if(idx>=0){ 
    all[idx].answer={content:req.body.content, created_at:new Date()}; 
    await db.push("/principal/questions", all); 
    
    // [알림 로직] 질문 작성자가 있다면 알림 발송
    if (all[idx].authorId) {
      await sendNotification(all[idx].authorId, 'principal', `🎓 교장선생님이 답변을 남기셨습니다: "${all[idx].title}"`);
    }
    res.json({ success: true }); 
  }
});

app.post('/api/principal/delete', async(req,res)=>{
  const pw=await getPrPw(); if(!pw || pw!==hashPassword(req.body.adminPassword)) return res.json({success:false, message:"비번 틀림"});
  let all=await db.getData("/principal/questions"); all=all.filter(x=>x.id!==req.body.questionId); await db.push("/principal/questions", all); res.json({success:true});
});

/* 5. 알림 조회 및 읽음 처리 */
app.post('/api/notifications/my', async(req, res) => {
  try {
    const list = await db.getData(`/notifications/${req.body.userId}`);
    // 최신순 정렬
    res.json({ success: true, list: list.reverse() });
  } catch { res.json({ success: true, list: [] }); }
});

app.post('/api/notifications/read', async(req, res) => {
  const { userId, notifId } = req.body;
  try {
    let list = await db.getData(`/notifications/${userId}`);
    // 해당 알림 삭제 (또는 isRead=true 처리. 여기선 삭제로 구현)
    list = list.filter(n => n.id !== notifId);
    await db.push(`/notifications/${userId}`, list);
    res.json({ success: true });
  } catch { res.json({ success: false }); }
});


/* 6. 열북타 & 스케줄러 & 급식 (기존 동일) */
app.post('/api/study/update', async (req, res) => {
  const { userId, subject, seconds } = req.body;
  const path = `/study/${new Date().toISOString().slice(0, 10)}/${userId}`;
  try {
    let d = {}; try { d = await db.getData(path); } catch { d = { total: 0, subjects: {} }; }
    d.total = (d.total || 0) + seconds; d.subjects[subject] = (d.subjects[subject] || 0) + seconds;
    await db.push(path, d); res.json({ success: true });
  } catch { res.json({ success: false }); }
});
app.get('/api/study/ranking', async (req, res) => {
  try {
    const data = await db.getData(`/study/${new Date().toISOString().slice(0, 10)}`);
    const ranking = Object.entries(data).map(([uid, val]) => ({ userId: uid, totalTime: val.total || 0, subject: Object.keys(val.subjects || {})[0] || "자습" }));
    ranking.sort((a, b) => b.totalTime - a.totalTime); res.json({ success: true, ranking: ranking.slice(0, 20) });
  } catch { res.json({ success: true, ranking: [] }); }
});
app.post('/api/schedule/add', async (req, res) => {
  const task = { id: crypto.randomUUID(), ...req.body };
  try { await db.push(`/schedules/${req.body.userId}[]`, task); res.json({ success: true }); }
  catch { await db.push(`/schedules/${req.body.userId}`, [task]); res.json({ success: true }); }
});
app.post('/api/schedule/my', async (req, res) => { try { res.json({ success: true, list: await db.getData(`/schedules/${req.body.userId}`) }); } catch { res.json({ success: true, list: [] }); } });
app.post('/api/schedule/delete', async (req, res) => { try { let list = await db.getData(`/schedules/${req.body.userId}`); list = list.filter(t => t.id !== req.body.taskId); await db.push(`/schedules/${req.body.userId}`, list); res.json({ success: true }); } catch { res.json({ success: false }); } });
app.get('/api/lunch', async (req, res) => {
  try {
    const url = `https://open.neis.go.kr/hub/mealServiceDietInfo?Type=json&ATPT_OFCDC_SC_CODE=${OFFICE_CODE}&SD_SCHUL_CODE=${SCHOOL_CODE}&MLSV_YMD=${new Date().toISOString().slice(0,10).replace(/-/g,'')}`;
    const r = await axios.get(url); const m = { breakfast: "정보없음", lunch: "정보없음", dinner: "정보없음" };
    if (r.data.mealServiceDietInfo) r.data.mealServiceDietInfo[1].row.forEach(x => {
      const n = x.DDISH_NM.replace(/\([^)]+\)/g,"").replace(/<br\/>/g,", ").replace(/\*/g,"");
      if(x.MMEAL_SC_NM==="조식") m.breakfast=n; if(x.MMEAL_SC_NM==="중식") m.lunch=n; if(x.MMEAL_SC_NM==="석식") m.dinner=n;
    });
    res.json({ success: true, date: new Date().toISOString().slice(0,10), data: m });
  } catch { res.json({ success: false }); }
});
app.post('/api/timetable', (req, res) => { res.json({ success: true, timetable: { "월":["국어","수학","영어"], "화":["과학","역사","체육"], "수":["체육","미술","음악"], "목":["사회","역사","진로"], "금":["자습","동아리","자치"] } }); });

app.listen(port, () => console.log(`✅ 서버 실행: http://localhost:${port}`));
