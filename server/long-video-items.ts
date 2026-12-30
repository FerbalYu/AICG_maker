import type { LongVideoJob } from '../shared/long-video.js';
import type { LongVideoDependencies } from './long-video-jobs.js';

type Db = Pick<LongVideoDependencies,'run'|'get'|'all'>;
export function createLongVideoItemStore(db:Db) {
  const init=async()=>{
    await db.run('CREATE TABLE IF NOT EXISTS long_video_items (job_id TEXT PRIMARY KEY,generation_id INTEGER NOT NULL UNIQUE)');
    await db.run('CREATE TABLE IF NOT EXISTS long_video_item_sources (generation_id INTEGER PRIMARY KEY,parent_id INTEGER NOT NULL,job_id TEXT NOT NULL,snapshot_json TEXT)');
    await db.run('CREATE TABLE IF NOT EXISTS long_video_asset_links (asset_id INTEGER PRIMARY KEY,job_id TEXT NOT NULL,role TEXT NOT NULL,segment_index INTEGER,attempt INTEGER,source_generation_id INTEGER,source_asset_id INTEGER)');
    await db.run('CREATE TABLE IF NOT EXISTS long_video_attempts (idempotency_key TEXT PRIMARY KEY,job_id TEXT NOT NULL,generation_id INTEGER NOT NULL,asset_id INTEGER NOT NULL,segment_index INTEGER NOT NULL,attempt INTEGER NOT NULL)');
    await db.run('CREATE INDEX IF NOT EXISTS idx_long_video_links_job ON long_video_asset_links(job_id,source_asset_id)');
    if(!(await db.all<{name:string}>('PRAGMA table_info(long_video_items)')).some(c=>c.name==='migrated'))await db.run('ALTER TABLE long_video_items ADD COLUMN migrated INTEGER NOT NULL DEFAULT 0');
  };
  const copyIntoItem=async(job:LongVideoJob,sourceId:number,segmentIndex:number,attempt:number)=>{
    const source=await db.get<{id:number;generation_id:number}>('SELECT id,generation_id FROM media_assets WHERE id=?',[sourceId]);
    if(!source)throw new Error('Long-video source asset missing');
    const existing=await db.get<{asset_id:number}>('SELECT l.asset_id FROM long_video_asset_links l JOIN media_assets a ON a.id=l.asset_id WHERE l.job_id=? AND l.source_asset_id=? AND l.segment_index=?',[job.id,sourceId,segmentIndex]);
    if(existing)return existing.asset_id;
    const interrupted=await db.get<{id:number}>('SELECT a.id FROM media_assets a JOIN media_assets s ON s.id=? LEFT JOIN long_video_asset_links l ON l.asset_id=a.id WHERE a.generation_id=? AND a.local_path=s.local_path AND a.kind=s.kind AND a.input_json IS s.input_json AND l.asset_id IS NULL LIMIT 1',[sourceId,job.generationId]);
    if(interrupted){await db.run("INSERT INTO long_video_asset_links(asset_id,job_id,role,segment_index,attempt,source_generation_id,source_asset_id) VALUES (?,?,'segment',?,?,?,?)",[interrupted.id,job.id,segmentIndex,attempt,source.generation_id,sourceId]);return interrupted.id;}
    const columns=(await db.all<{name:string}>('PRAGMA table_info(media_assets)')).map(c=>c.name).filter(c=>!['id','generation_id','sort_order'].includes(c));
    if(columns.some(c=>!/^\w+$/.test(c)))throw new Error('Unexpected asset schema');
    const result=await db.run(`INSERT INTO media_assets (generation_id,sort_order,${columns.join(',')}) SELECT ?,COALESCE((SELECT MAX(sort_order)+1 FROM media_assets WHERE generation_id=?),0),${columns.join(',')} FROM media_assets WHERE id=?`,[job.generationId,job.generationId,sourceId]) as {lastID:number};
    await db.run('INSERT INTO long_video_asset_links (asset_id,job_id,role,segment_index,attempt,source_generation_id,source_asset_id) VALUES (?,?,\'segment\',?,?,?,?)',[result.lastID,job.id,segmentIndex,attempt,source.generation_id,sourceId]);
    return result.lastID;
  };
  const sync=async(job:LongVideoJob)=>{
    let owner=await db.get<{generation_id:number;migrated:number}>('SELECT generation_id,migrated FROM long_video_items WHERE job_id=?',[job.id]);
    if(!owner||!owner.migrated){
      // Only move items proven to have been created by this task. Attached user media is copied instead.
      const own=await db.all<{generation_id:number;idempotency_key:string}>('SELECT generation_id,idempotency_key FROM generation_requests WHERE idempotency_key LIKE ? ORDER BY generation_id',[`${job.id}:segment:%`]);
      let parent=owner?.generation_id||own[0]?.generation_id;
      if(!parent){
        const result=await db.run("INSERT INTO generations(type,mode,prompt,status,progress,model,aspect_ratio,resolution,duration,n,meta_json,phase) VALUES ('video','generate',?,'processing',0,?,?,?,?,1,?,'queued')",[job.sourcePrompt,job.binding.modelId,job.aspectRatio,job.resolution,job.targetSeconds,JSON.stringify({long_video_job_id:job.id})]) as {lastID:number};
        parent=result.lastID;
      }
      if(!owner)await db.run('INSERT INTO long_video_items(job_id,generation_id) VALUES (?,?)',[job.id,parent]);
      owner={generation_id:parent,migrated:0};
      for(const request of own){
        const match=request.idempotency_key.match(/:segment:(\d+):attempt:(\d+)$/);if(!match)continue;
        const index=Number(match[1]),attempt=Number(match[2]);
        const assets=await db.all<{id:number}>(`SELECT a.id FROM media_assets a LEFT JOIN long_video_asset_links l ON l.asset_id=a.id WHERE (a.generation_id=? AND l.asset_id IS NULL) OR (l.job_id=? AND l.source_generation_id=? AND l.segment_index=? AND l.attempt=?) ORDER BY a.id`,[request.generation_id,job.id,request.generation_id,index,attempt]);
        for(const asset of assets){
          await db.run("INSERT OR IGNORE INTO long_video_asset_links(asset_id,job_id,role,segment_index,attempt,source_generation_id,source_asset_id) VALUES (?,?,'segment',?,?,?,?)",[asset.id,job.id,index,attempt,request.generation_id,asset.id]);
          await db.run('UPDATE media_assets SET generation_id=?,sort_order=? WHERE id=?',[parent,index*100+attempt,asset.id]);
          await db.run('INSERT OR IGNORE INTO long_video_attempts VALUES (?,?,?,?,?,?)',[request.idempotency_key,job.id,parent,asset.id,index,attempt]);
        }
        await db.run("INSERT OR IGNORE INTO long_video_item_sources SELECT id,?,?,json_object('prompt',prompt,'request_id',request_id,'model',model,'duration',duration,'meta_json',meta_json,'status',status) FROM generations WHERE id=?",[parent,job.id,request.generation_id]);
      }
      await db.run('UPDATE long_video_items SET migrated=1 WHERE job_id=?',[job.id]);
    }
    // Recover roots created just before an interrupted owner-map insertion, preserving their audit rows.
    await db.run("INSERT OR IGNORE INTO long_video_item_sources SELECT g.id,?,?,json_object('prompt',g.prompt,'request_id',g.request_id,'model',g.model,'duration',g.duration,'meta_json',g.meta_json,'status',g.status) FROM generations g WHERE CASE WHEN json_valid(g.meta_json) THEN json_extract(g.meta_json,'$.long_video_job_id') END=? AND g.id<>? AND g.request_id IS NULL AND NOT EXISTS(SELECT 1 FROM media_assets a WHERE a.generation_id=g.id) AND NOT EXISTS(SELECT 1 FROM generation_requests r WHERE r.generation_id=g.id) AND NOT EXISTS(SELECT 1 FROM long_video_items i WHERE i.generation_id=g.id)",[owner.generation_id,job.id,job.id,owner.generation_id]);
    job.generationId=owner.generation_id;
    for(const segment of job.segments){
      if(!segment.assetId)continue;
      const asset=await db.get<{generation_id:number}>('SELECT generation_id FROM media_assets WHERE id=?',[segment.assetId]);
      if(asset&&asset.generation_id!==job.generationId){
        segment.assetId=await copyIntoItem(job,segment.assetId,segment.index,segment.attempt);
        // Keep the original attempt identity for audits and existing storyboard fingerprints.
      }
      if(asset)await db.run("INSERT OR IGNORE INTO long_video_asset_links(asset_id,job_id,role,segment_index,attempt,source_generation_id,source_asset_id) VALUES (?,?,'segment',?,?,?,?)",[segment.assetId,job.id,segment.index,segment.attempt,segment.generationId||asset.generation_id,segment.assetId]);
    }
    for(const segment of job.segments){
      const previous=await db.all<{asset_id:number}>('SELECT asset_id FROM long_video_asset_links WHERE job_id=? AND segment_index=? AND attempt<? ORDER BY attempt',[job.id,segment.index,segment.attempt]);
      if(previous.length)segment.previousAssetIds=[...new Set([...(segment.previousAssetIds||[]),...previous.map(a=>a.asset_id)])];
    }
    if(job.output){
      const local=job.output.url.replace(/^\/media\//,'');
      let asset=await db.get<{id:number}>('SELECT a.id FROM media_assets a LEFT JOIN long_video_asset_links l ON l.asset_id=a.id WHERE a.generation_id=? AND a.local_path=? AND (l.role=\'final\' OR CASE WHEN json_valid(a.input_json) THEN json_extract(a.input_json,\'$.assembled_locally\') ELSE 0 END=1)',[job.generationId,local]);
      if(!asset){
        const result=await db.run("INSERT INTO media_assets (generation_id,kind,prompt,mode,local_path,result_url,mime_type,duration_sec,sort_order,status,progress,phase,input_json) VALUES (?,'video',?,'generate',?,?,'video/mp4',?,10000,'ready',100,'done',?)",[job.generationId,job.sourcePrompt,local,job.output.url,job.output.seconds,JSON.stringify({long_video_job_id:job.id,long_video_role:'final',source_assets:job.segments.map(s=>({asset_id:s.assetId,generation_id:s.generationId,trim_start:s.trimStart,trim_end:s.trimEnd})),assembled_locally:true})]) as {lastID:number};
        asset={id:result.lastID};
      }
      await db.run("INSERT OR IGNORE INTO long_video_asset_links(asset_id,job_id,role) VALUES (?,?,'final')",[asset.id,job.id]);
      job.output.assetId=asset.id;
    }
    const complete=job.status==='completed';const failed=job.status==='failed';
    await db.run("UPDATE generations SET prompt=?,duration=?,status=?,progress=?,phase=?,error_message=?,meta_json=json_set(CASE WHEN json_valid(meta_json) THEN meta_json ELSE '{}' END,'$.long_video_job_id',?,'$.long_video_title',?) WHERE id=?",[job.sourcePrompt,job.targetSeconds,complete?'completed':failed?'failed':'processing',complete?100:Math.min(99,Math.round(job.segments.filter(s=>s.status==='accepted').length/Math.max(1,job.segments.length)*95)),job.phase,job.error||null,job.id,job.title,job.generationId]);
  };
  const recover=async(key:string)=>db.get<{id:number;assetId:number}>('SELECT generation_id AS id,asset_id AS assetId FROM long_video_attempts WHERE idempotency_key=?',[key]);
  /**
   * 删除任务时只收回这个任务对 item 的归属：素材、generations 与文件全部保留，
   * item 退回普通视频条目，分段来源快照继续挡住重复的子代 generation。
   */
  const remove=async(jobId:string)=>{
    const owner=await db.get<{generation_id:number}>('SELECT generation_id FROM long_video_items WHERE job_id=?',[jobId]);
    await db.run('DELETE FROM long_video_asset_links WHERE job_id=?',[jobId]);
    await db.run('DELETE FROM long_video_attempts WHERE job_id=?',[jobId]);
    await db.run('DELETE FROM long_video_items WHERE job_id=?',[jobId]);
    // The reserved item is kept at `processing` while its task exists. Without this
    // release, deleting a task that never produced anything leaves a gallery item
    // that reports "processing" forever and refuses deletion with GENERATION_BUSY.
    if(owner){
      const assets=await db.get<{n:number}>('SELECT COUNT(*) AS n FROM media_assets WHERE generation_id=?',[owner.generation_id]);
      const requests=await db.get<{n:number}>('SELECT COUNT(*) AS n FROM generation_requests WHERE generation_id=?',[owner.generation_id]);
      if(!assets?.n&&!requests?.n){
        // Provably empty reservation: no media and no upstream request, nothing to preserve.
        await db.run('DELETE FROM long_video_item_sources WHERE parent_id=?',[owner.generation_id]);
        await db.run('DELETE FROM generations WHERE id=?',[owner.generation_id]);
      }else{
        await db.run("UPDATE generations SET status='failed',phase=?,error_message=? WHERE id=? AND status='processing'",['长视频任务已删除，生成未完成','LONG_VIDEO_TASK_DELETED',owner.generation_id]);
      }
    }
  };
  return {init,sync,recover,remove,copyIntoItem};
}
