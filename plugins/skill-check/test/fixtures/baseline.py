# COPIED from /Users/jowolff/agent-scratch/jo-wolff-plugins/skill-check/baseline.py (the plan's baseline tally, 2026-12-14),
# unchanged below this header, so test/measure.test.mjs can compare scripts/measure.mjs's transcript
# Skill-call count against it on the same window. Run with python3 -I <this file> <hours>.
import json,sys,glob,os,time
since=time.time()-float(sys.argv[1])*3600
rows=[];forced_shapes={}
for f in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')):
  if os.path.getmtime(f)<since: continue
  band=False;skill=0;tools=0;band_prompts=0;opener=0
  for l in open(f,errors='replace'):
    try:d=json.loads(l)
    except:continue
    if d.get('isSidechain'):continue
    ts=d.get('timestamp')
    if not ts: continue
    import datetime
    t=datetime.datetime.fromisoformat(ts.replace('Z','+00:00')).timestamp()
    if t<since: continue
    if d.get('type')=='user':
      c=(d.get('message') or {}).get('content')
      s=c if isinstance(c,str) else ''.join(p.get('text','') for p in c if isinstance(p,dict) and p.get('type')=='text') if isinstance(c,list) else ''
      if s.startswith('[INCOMING BAND MESSAGE]') or s.startswith('[BAND MESSAGE PUSHED'): band=True;band_prompts+=1
      if 'Stop hook feedback' in s[:200]:
        k=('isMeta=%s'%d.get('isMeta'), 'str' if isinstance(c,str) else 'list'); forced_shapes[k]=forced_shapes.get(k,0)+1
    if d.get('type')=='assistant':
      for p in (d.get('message') or {}).get('content') or []:
        if isinstance(p,dict) and p.get('type')=='tool_use':
          tools+=1
          if p.get('name')=='Skill': skill+=1
  if band_prompts: rows.append((os.path.basename(f)[:8],band_prompts,tools,skill))
print('band sessions',len(rows),'band prompts',sum(r[1] for r in rows),'tool calls',sum(r[2] for r in rows),'Skill calls',sum(r[3] for r in rows))
print('stop-feedback user entry shapes',forced_shapes)
