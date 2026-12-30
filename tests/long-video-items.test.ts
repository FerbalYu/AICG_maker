import test from 'node:test';
import assert from 'node:assert/strict';
import sqlite3 from 'sqlite3';
import {createLongVideoItemStore} from '../server/long-video-items.js';
import type {LongVideoJob} from '../shared/long-video.js';
function fixture(){
 const sql=new sqlite3.Database(':memory:');
 const db={run:(s:string,p:unknown[]=[])=>new Promise<{lastID:number;changes:number}>((resolve,reject)=>sql.run(s,p,function(e){if(e){reject(e);return;}resolve({lastID:this.lastID,changes:this.changes});})),get:<T>(s:string,p:unknown[]=[])=>new Promise<T|undefined>((resolve,reject)=>sql.get(s,p,(e,r)=>e?reject(e):resolve(r as T))),all:<T>(s:string,p:unknown[]=[])=>new Promise<T[]>((resolve,reject)=>sql.all(s,p,(e,r)=>e?reject(e):resolve(r as T[])))};
 const init=async()=>{
  await db.run('CREATE TABLE generations(id INTEGER PRIMARY KEY,type TEXT,mode TEXT,prompt TEXT,status TEXT,progress INTEGER,model TEXT,aspect_ratio TEXT,resolution TEXT,duration INTEGER,n INTEGER,meta_json TEXT,phase TEXT,error_message TEXT,request_id TEXT)');
  await db.run('CREATE TABLE media_assets(id INTEGER PRIMARY KEY,generation_id INTEGER,kind TEXT,prompt TEXT,mode TEXT,local_path TEXT,result_url TEXT,mime_type TEXT,duration_sec REAL,sort_order INTEGER,status TEXT,progress INTEGER,phase TEXT,input_json TEXT,request_id TEXT)');
  await db.run('CREATE TABLE generation_requests(idempotency_key TEXT PRIMARY KEY,generation_id INTEGER)');
 };
 return {db,init,close:()=>new Promise<void>(resolve=>sql.close(()=>resolve()))};
}
function job(){return {id:'task',title:'原故事',sourcePrompt:'降落后进洞发现空座',targetSeconds:45,resolution:'768p',aspectRatio:'16:9',binding:{modelId:'fixture'},status:'completed',phase:'成片完成',segments:[1,2,3].map((index)=>({index,attempt:index===2?2:1,generationId:index===1?10:index===2?12:13,assetId:index===1?100:index===2?102:103,status:'accepted',trimStart:0,trimEnd:15})),output:{url:'/media/existing-final.mp4',path:'/existing-final.mp4',seconds:45,frames:1080,width:1344,height:768,hasAudio:true}} as LongVideoJob;}

test('legacy segment items merge ownership without deleting requests, metadata or source files; final asset is idempotent',async()=>{
 const f=fixture();try{
  await f.init();const store=createLongVideoItemStore(f.db);await store.init();
  for(const [id,index,attempt] of [[10,1,1],[11,2,1],[12,2,2],[13,3,1]]){
   await f.db.run("INSERT INTO generations(id,prompt,status,request_id,meta_json) VALUES (?,?,'completed',?,?)",[id,`段${index}`,`ticket-${id}`,JSON.stringify({upstream_request:{model:`model-${id}`,provider:'original'}})]);
   await f.db.run("INSERT INTO media_assets(id,generation_id,kind,local_path,request_id,input_json) VALUES (?,?,'video',?,?,?)",[id+90,id,`original-${id}.mp4`,`ticket-${id}`,JSON.stringify({exact_prompt:`完整原文${id}`})]);
   await f.db.run('INSERT INTO generation_requests VALUES (?,?)',[`task:segment:${index}:attempt:${attempt}`,id]);
  }
  const j=job();const outputBefore=JSON.stringify(j.output);await store.sync(j);await store.sync(j);
  // A restart can interrupt ownership migration or final-link insertion; repeat safely.
  await f.db.run('UPDATE long_video_items SET migrated=0 WHERE job_id=?',[j.id]);
  await f.db.run('DELETE FROM long_video_asset_links WHERE asset_id=?',[j.output!.assetId]);
  await f.db.run('UPDATE media_assets SET generation_id=13 WHERE id=103');
  const restored=createLongVideoItemStore(f.db);await restored.init();await restored.sync(j);
  await f.db.run("INSERT INTO generations(id,prompt,request_id,meta_json) VALUES (99,'中断的同任务空item',NULL,'{\"long_video_job_id\":\"task\"}')");await restored.sync(j);
  assert.equal((await f.db.get<{parent_id:number}>('SELECT parent_id FROM long_video_item_sources WHERE generation_id=99'))?.parent_id,10);
  assert.equal(j.generationId,10);assert.deepEqual(j.segments.map(s=>s.generationId),[10,12,13]);
  const assets=await f.db.all<{generation_id:number;local_path:string;request_id:string;input_json:string}>('SELECT * FROM media_assets ORDER BY id');assert.equal(assets.length,5);assert.ok(assets.every(a=>a.generation_id===10));
  for(let i=0;i<4;i++){assert.equal(assets[i].local_path,`original-${10+i}.mp4`);assert.equal(assets[i].request_id,`ticket-${10+i}`);assert.equal(JSON.parse(assets[i].input_json).exact_prompt,`完整原文${10+i}`);}
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM generations'))?.n,5);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM generations g WHERE NOT EXISTS(SELECT 1 FROM long_video_item_sources s WHERE s.generation_id=g.id AND s.parent_id<>s.generation_id)'))?.n,1);
  assert.deepEqual(await store.recover('task:segment:2:attempt:2'),{id:10,assetId:102});assert.equal(await store.recover('missing'),undefined);
  const snapshot=await f.db.get<{snapshot_json:string}>('SELECT snapshot_json FROM long_video_item_sources WHERE generation_id=10');assert.equal(JSON.parse(JSON.parse(snapshot!.snapshot_json).meta_json).upstream_request.model,'model-10');
  assert.equal(JSON.stringify({...j.output,assetId:undefined}),outputBefore);
 }finally{await f.close();}
});

test('deleting a task drops only its ownership rows and leaves media, generations and other tasks alone',async()=>{
 const f=fixture();try{
  await f.init();const store=createLongVideoItemStore(f.db);await store.init();
  for(const [id,index] of [[10,1],[13,3]]){
   await f.db.run("INSERT INTO generations(id,prompt,status,request_id) VALUES (?,?,'completed',?)",[id,`段${index}`,`ticket-${id}`]);
   await f.db.run("INSERT INTO media_assets(id,generation_id,kind,local_path,input_json) VALUES (?,?,'video',?,'{}')",[id+90,id,`original-${id}.mp4`]);
   await f.db.run('INSERT INTO generation_requests VALUES (?,?)',[`task:segment:${index}:attempt:1`,id]);
  }
  const j=job();j.segments=[j.segments[0],j.segments[2]];await store.sync(j);
  await f.db.run('INSERT INTO long_video_items(job_id,generation_id) VALUES (?,?)',['other',77]);
  await f.db.run("INSERT INTO long_video_asset_links(asset_id,job_id,role) VALUES (?,?,'final')",[778,'other']);
  await f.db.run("INSERT INTO long_video_attempts VALUES (?,?,?,?,?,?)",['other:segment:1:attempt:1','other',77,778,1,1]);
  const mediaBefore=(await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM media_assets'))!.n;
  const hiddenBefore=(await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_item_sources WHERE job_id=?' ,[j.id]))!.n;
  await store.remove(j.id);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_items WHERE job_id=?',[j.id]))!.n,0);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_asset_links WHERE job_id=?',[j.id]))!.n,0);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_attempts WHERE job_id=?',[j.id]))!.n,0);
  // 任务记录消失，画廊 item 与它下面的素材、隐藏的分段来源保持原样。
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM media_assets'))!.n,mediaBefore);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_item_sources WHERE job_id=?',[j.id]))!.n,hiddenBefore);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_items WHERE job_id=?' ,['other']))!.n,1);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_asset_links WHERE job_id=?' ,['other']))!.n,1);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_attempts WHERE job_id=?' ,['other']))!.n,1);
 }finally{await f.close();}
});

test('a branch owns copied prefix assets and preserves source attempts and shared files across repeated synchronization', async () => {
 const f=fixture();try {
  await f.init();const store=createLongVideoItemStore(f.db);await store.init();
  await f.db.run("INSERT INTO generations(id,prompt,status,request_id,meta_json) VALUES (10,'原段','completed','original-request','{\"upstream_request\":{\"provider\":\"original\"}}')");
  await f.db.run("INSERT INTO media_assets(id,generation_id,kind,local_path,input_json,request_id,status) VALUES (100,10,'video','shared-source.mp4','{\"prompt\":\"逐字原文\"}','original-request','ready')");
  await f.db.run('INSERT INTO generation_requests VALUES (?,?)', ['task:segment:1:attempt:1', 10]);
  const original={...job(),segments:[job().segments[0]],output:undefined};await store.sync(original);
  const sourceBefore=await f.db.get('SELECT * FROM media_assets WHERE id=100');
  const branch={...original,id:'branch-task',generationId:undefined,branchOfJobId:original.id,branchFromSegment:2,segments:JSON.parse(JSON.stringify(original.segments)),status:'draft' as const};
  await store.sync(branch);await store.sync(branch);
  assert.notEqual(branch.generationId,original.generationId);assert.notEqual(branch.segments[0].assetId,100);
  assert.deepEqual(await f.db.get('SELECT * FROM media_assets WHERE id=100'),sourceBefore);
  const copied=await f.db.get<{generation_id:number;local_path:string;input_json:string;request_id:string}>('SELECT * FROM media_assets WHERE id=?',[branch.segments[0].assetId]);
  assert.equal(copied!.generation_id,branch.generationId);assert.equal(copied!.local_path,'shared-source.mp4');assert.equal(copied!.request_id,'original-request');assert.equal(JSON.parse(copied!.input_json).prompt,'逐字原文');
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM media_assets'))!.n,2);
  assert.deepEqual(await store.recover('task:segment:1:attempt:1'),{id:10,assetId:100});
  assert.equal(await store.recover('branch-task:segment:1:attempt:1'),undefined,'reusing media must not fabricate a paid request');
  await store.remove(original.id);
  assert.equal((await f.db.get<{local_path:string}>('SELECT local_path FROM media_assets WHERE id=?',[branch.segments[0].assetId]))!.local_path,'shared-source.mp4');
 } finally {await f.close();}
});

test('deleting a task that never produced anything also releases its reserved gallery item',async()=>{
 const f=fixture();try{
  await f.init();const store=createLongVideoItemStore(f.db);await store.init();
  // 只保存了计划：预留了一个没有任何素材与请求的空 item。
  const draft={...job(),id:'draft-task',status:'draft' as const,phase:'计划待开始',segments:[],output:undefined};
  await store.sync(draft);
  const reserved=await f.db.get<{status:string}>('SELECT status FROM generations WHERE id=?',[draft.generationId]);
  assert.equal(reserved?.status,'processing');
  await store.remove(draft.id);
  // 空预留没有可保留的东西：不能让画廊留一条永远「处理中」且删不掉的记录。
  assert.equal(await f.db.get('SELECT id FROM generations WHERE id=?',[draft.generationId]),undefined);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_items WHERE job_id=?',[draft.id]))!.n,0);
 }finally{await f.close();}
});

test('deleting a task that already produced media keeps the item but stops it reporting as processing',async()=>{
 const f=fixture();try{
  await f.init();const store=createLongVideoItemStore(f.db);await store.init();
  await f.db.run("INSERT INTO generations(id,prompt,status) VALUES (70,'已提交段','processing')");
  await f.db.run("INSERT INTO media_assets(id,generation_id,kind,local_path,input_json) VALUES (700,70,'video','produced.mp4','{}')");
  const j={...job(),id:'partial-task',status:'paused' as const,phase:'已暂停后续',segments:[],output:undefined};
  await f.db.run("INSERT INTO long_video_items(job_id,generation_id) VALUES (?,?)",[j.id,70]);
  await store.remove(j.id);
  const item=await f.db.get<{status:string;error_message:string}>('SELECT status,error_message FROM generations WHERE id=70');
  assert.equal(item?.status,'failed');
  assert.equal(item?.error_message,'LONG_VIDEO_TASK_DELETED');
  // 真实素材仍然保留，用户可以照常删除或复用。
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM media_assets WHERE generation_id=70'))!.n,1);
 }finally{await f.close();}
});

 test('attaching an unrelated user video copies its asset record and preserves its original gallery item',async()=>{
 const f=fixture();try{
  await f.init();const store=createLongVideoItemStore(f.db);await store.init();
  await f.db.run("INSERT INTO generations(id,prompt,status) VALUES (50,'用户原视频','completed')");await f.db.run("INSERT INTO media_assets(id,generation_id,kind,local_path,input_json) VALUES (600,50,'video','original-user.mp4','{\"prompt\":\"原文\"}')");
  const j={...job(),id:'attached',segments:[{...job().segments[0],generationId:50,assetId:600}],output:undefined};await store.sync(j);await store.sync(j);
  assert.notEqual(j.generationId,50);assert.notEqual(j.segments[0].assetId,600);assert.equal(j.segments[0].generationId,50);
  assert.equal((await f.db.get<{generation_id:number}>('SELECT generation_id FROM media_assets WHERE id=600'))?.generation_id,50);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM long_video_item_sources WHERE generation_id=50'))?.n,0);
  assert.equal((await f.db.get<{n:number}>('SELECT COUNT(*) AS n FROM media_assets'))?.n,2);
 }finally{await f.close();}
});
