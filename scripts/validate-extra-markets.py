# Offline dry run: widen the universal engine's validated market set to 1X2 /
# double chance / BTTS. Replicates scripts/universal.js exactly (walk-forward
# backtest over teamdata.json, Dixon-Coles rho=-0.05, LLIE branch split,
# calibration weighting, thresholds, confidence labels), verifies itself
# against the stored data/universal-validation.json numbers, then measures what
# each new market would add per confidence tier. Reads only; writes only to
# _dryrun/. No push, no live-site change.
import json, math, re, os
os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
NORM = lambda s: re.sub(r'[^a-z0-9]', '', str(s or '').lower())
RHO, MAXG = -0.05, 10
def is_reserve(n):
    n = str(n or '')
    return bool(re.match(r'^jong', n) or re.search(r'ii$', n) or re.search(r'u(19|20|21|22|23)$', n) or re.search(r'reserves?$', n))
def pois(l, k):
    p = math.exp(-l) * (l ** k)
    for i in range(2, k + 1): p /= i
    return p
def matrix(lh, la):
    m = [[0.0]*(MAXG+1) for _ in range(MAXG+1)]; tot = 0.0
    for x in range(MAXG+1):
        for y in range(MAXG+1):
            p = pois(lh, x) * pois(la, y)
            if x == 0 and y == 0: p *= 1 - lh*la*RHO
            elif x == 0 and y == 1: p *= 1 + lh*RHO
            elif x == 1 and y == 0: p *= 1 + la*RHO
            elif x == 1 and y == 1: p *= 1 - RHO
            p = max(p, 1e-12); m[x][y] = p; tot += p
    for x in range(MAXG+1):
        for y in range(MAXG+1): m[x][y] /= tot
    return m
def probs(m):
    h=d=a=b=0.0; tot={}
    for x in range(MAXG+1):
        for y in range(MAXG+1):
            p=m[x][y]
            if x>y: h+=p
            elif x==y: d+=p
            else: a+=p
            if x>0 and y>0: b+=p
            tot[x+y]=tot.get(x+y,0.0)+p
    line=lambda t: sum(v for g,v in tot.items() if g>t)
    o15,o25,o35=line(1.5),line(2.5),line(3.5)
    return dict(pH=h,pD=d,pA=a,pO15=o15,pU15=1-o15,pO25=o25,pU25=1-o25,pO35=o35,pU35=1-o35,pBttsY=b,pBttsN=1-b,pDC1X=h+d,pDC12=h+a,pDCX2=d+a)
def new_state(): return dict(n=0,hg=0.0,ag=0.0,T={})
def add_match(st,h,a,hs,as_):
    st['n']+=1; st['hg']+=hs; st['ag']+=as_
    for nm,gf,ga in ((h,hs,as_),(a,as_,hs)):
        t=st['T'].setdefault(NORM(nm),dict(n=0,gf=0,ga=0)); t['n']+=1; t['gf']+=gf; t['ga']+=ga
def k_for(t):
    if not t: return 6
    if is_reserve(NORM(t.get('name'))): return 8  # tallies carry no name; mirrors JS where this never fires
    return 6 if t['n']<3 else (5 if t['n']<5 else 3)
def ratings(st):
    if st['n']:
        avg_goals=(st['hg']+st['ag'])/st['n']; avg_home=st['hg']/st['n']; avg_away=st['ag']/st['n']
    else: avg_goals=avg_home=avg_away=None
    base=avg_goals/2 if avg_goals else None
    R={}
    for k,t in st['T'].items():
        w=t['n']/(t['n']+k_for(t))
        R[k]=dict(att=(1+w*((t['gf']/t['n'])/base-1)) if base else 1.0,
                  deff=(1+w*((t['ga']/t['n'])/base-1)) if base else 1.0, n=t['n'])
    return dict(avgGoals=avg_goals,avgHome=avg_home,avgAway=avg_away,R=R)
def lambdas(st,hN,aN):
    r=ratings(st)
    if r['avgHome'] is None: return None
    th=r['R'].get(hN); ta=r['R'].get(aN)
    if not th or not ta: return None
    wH=th['n']/(th['n']+k_for(th)); wA=ta['n']/(ta['n']+k_for(ta))
    lh=min(4.5,max(0.2,r['avgHome']*th['att']*ta['deff']))
    la=min(4.5,max(0.2,r['avgAway']*ta['att']*th['deff']))
    return dict(lh=lh,la=la,thN=th['n'],taN=ta['n'],avgGoals=r['avgGoals'],avgHome=r['avgHome'],avgAway=r['avgAway'])

td=json.load(open('teamdata.json'))['days']; dates=sorted(td)
allj=json.load(open('all.json' if os.path.exists('all.json') else 'data/all.json'))
store_last=dates[-1]
stale_days=max(0,round((__import__('datetime').date.fromisoformat(allj['date'])-__import__('datetime').date.fromisoformat(store_last)).days))
stale=stale_days>10
L={}
for d in dates:
    for m in td[d]: L.setdefault(m[0],new_state())
reg=None
try: reg=json.load(open('data/llie-competitions.json'))
except Exception: pass
comps0=(reg.get('competitions') or reg.get('comps') or []) if reg else []
colliding=set()
for c in comps0:
    if c.get('collision'):
        for s in (c.get('kickoff_slugs') or []): colliding.add(NORM(s))
kept_team={}; branch_count={}; identity_excluded=0; MINC=20
for slug in colliding:
    ms=[m for d in dates for m in td[d] if m[0]==slug]
    if len(ms)<8: continue
    par={}
    def find(x):
        while par[x]!=x: par[x]=par[par[x]]; x=par[x]
        return x
    def uni(x,y):
        x,y=find(x),find(y)
        if x!=y: par[y]=x
    for m in ms:
        h,a=NORM(m[1]),NORM(m[2]); par.setdefault(h,h); par.setdefault(a,a); uni(h,a)
    members={}
    for t in par: members.setdefault(find(t),[]).append(t)
    comp_of={}; idx=0
    for r in members:
        keep=set(members[r])
        cnt=sum(1 for m in ms if NORM(m[1]) in keep and NORM(m[2]) in keep)
        if cnt>=MINC:
            key=slug+'#'+str(idx)
            for t in keep: comp_of[t]=key
            L[key]=new_state(); idx+=1
    if idx: kept_team[slug]=comp_of; branch_count[slug]=idx
    for m in ms:
        kH,kA=comp_of.get(NORM(m[1])),comp_of.get(NORM(m[2]))
        if (not kH) or kH!=kA: identity_excluded+=1
def state_key(slug,h,a):
    co=kept_team.get(slug)
    if not co: return slug if slug in L else None
    kH,kA=co.get(NORM(h)),co.get(NORM(a))
    return kH if kH and kH==kA else None

rows=[]  # graded walk-forward rows: prediction vs real result, all markets
overall={}; by_league={}
def bucket(store,key):
    s=store.setdefault(key,dict(n=0,hits=0,brier=0.0,ll=0.0)); return s
for d in dates:
    graded=[]
    for m in td[d]:
        key=state_key(m[0],m[1],m[2])
        if not key: continue
        st=L[key]
        if st['n']>=5:
            lp=lambdas(st,NORM(m[1]),NORM(m[2]))
            if lp: graded.append((key,st['n'],lp,probs(matrix(lp['lh'],lp['la'])),m))
    for m in td[d]:
        key=state_key(m[0],m[1],m[2])
        if key: add_match(L[key],m[1],m[2],m[3],m[4])
    for key,stn,lp,P,m in graded:
        hs,as_=m[3],m[4]; yH,yD,yA=hs>as_,hs==as_,hs<as_
        rows.append(dict(d=d,key=key,slug=m[0],h=m[1],a=m[2],hs=hs,as_=as_,stn=stn,lp=lp,P=P,
                         res=is_reserve(NORM(m[1])) or is_reserve(NORM(m[2]))))
        so=bucket(overall,'1X2'); sl=bucket(by_league.setdefault(key,{}),'1X2')
        for s in (so,sl):
            s['n']+=1
            y=dict(H=yH,D=yD,A=yA)
            b=(P['pH']-y['H'])**2+(P['pD']-y['D'])**2+(P['pA']-y['A'])**2
            s['brier']+=b; s['ll']+=-math.log(max(P['pH'] if yH else P['pD'] if yD else P['pA'],1e-12))
            if (yH and P['pH']>=P['pA']) or (yA and P['pA']>P['pH']) or (yD and P['pD']>P['pH'] and P['pD']>=P['pA']): s['hits']+=1
        for mk,p,y in (('O1.5',P['pO15'],hs+as_>1.5),('O2.5',P['pO25'],hs+as_>2.5),('U2.5',P['pU25'],hs+as_<2.5),('U3.5',P['pU35'],hs+as_<3.5),('BTTS',P['pBttsY'],hs>0 and as_>0)):
            for s in (bucket(overall,mk),bucket(by_league.setdefault(key,{}),mk)):
                s['n']+=1; s['brier']+=(p-(1 if y else 0))**2; s['ll']+=-(math.log(max(p,1e-12)) if y else math.log(max(1-p,1e-12)))
                if (p>=0.5)==y: s['hits']+=1
        for mk,p,y in (('DC1X',P['pDC1X'],hs>=as_),('DC12',P['pDC12'],hs!=as_),('DCX2',P['pDCX2'],hs<=as_)):
            for s in (bucket(overall,mk),bucket(by_league.setdefault(key,{}),mk)):
                s['n']+=1; s['brier']+=(p-(1 if y else 0))**2; s['ll']+=-(math.log(max(p,1e-12)) if y else math.log(max(1-p,1e-12)))
                if (p>=0.5)==y: s['hits']+=1
for store in (overall,):
    for k,s in store.items():
        s['acc']=round(s['hits']/s['n'],3) if s['n'] else None
        s['brier']=round(s['brier']/s['n'],4) if s['n'] else None
        s['ll']=round(s['ll']/s['n'],4) if s['n'] else None
for slug,v in by_league.items():
    for k,s in v.items():
        s['acc']=round(s['hits']/s['n'],3) if s['n'] else None
        s['brier']=round(s['brier']/s['n'],4) if s['n'] else None
        s['ll']=round(s['ll']/s['n'],4) if s['n'] else None

# verify the port against the stored validation before using it
stored=json.load(open('data/universal-validation.json'))['overall']
ok=all(stored[k]['n']==overall[k]['n'] and stored[k]['acc']==overall[k]['acc'] and stored[k]['brier']==overall[k]['brier'] and stored[k]['ll']==overall[k]['ll'] for k in ('1X2','BTTS','DC1X','DC12','DCX2','O1.5','O2.5','U2.5','U3.5'))

SEL_OUTCOME={
 ('1X2','Home win'):lambda hs,a:hs>a,('1X2','Draw'):lambda hs,a:hs==a,('1X2','Away win'):lambda hs,a:hs<a,
 ('DC1X','1X'):lambda hs,a:hs>=a,('DC12','12'):lambda hs,a:hs!=a,('DCX2','X2'):lambda hs,a:hs<=a,
 ('O1.5','Over 1.5'):lambda hs,a:hs+a>1.5,('O2.5','Over 2.5'):lambda hs,a:hs+a>2.5,
 ('U2.5','Under 2.5'):lambda hs,a:hs+a<2.5,('U3.5','Under 3.5'):lambda hs,a:hs+a<3.5,
 ('BTTS','BTTS Yes'):lambda hs,a:hs>0 and a>0,('BTTS','BTTS No'):lambda hs,a:not(hs>0 and a>0)}
CANDS=[('1X2','Home win','pH','1X2'),('1X2','Draw','pD','1X2'),('1X2','Away win','pA','1X2'),
 ('DC1X','1X','pDC1X','DC1X'),('DC12','12','pDC12','DC12'),('DCX2','X2','pDCX2','DCX2'),
 ('O/U','Over 1.5','pO15','O1.5'),('O/U','Over 2.5','pO25','O2.5'),('O/U','Under 2.5','pU25','U2.5'),('O/U','Under 3.5','pU35','U3.5'),
 ('BTTS','BTTS Yes','pBttsY','BTTS'),('BTTS','BTTS No','pBttsN','BTTS')]
TH_CUR={'1X2':0.55,'O1.5':0.60,'O2.5':0.60,'U2.5':0.60,'U3.5':0.60,'BTTS':0.60}  # DC keys missing in live code: DC can never qualify
TH_WIDE=dict(TH_CUR,DC1X=0.70,DC12=0.70,DCX2=0.70)
def analyse(th):
    best_dist={}; qual={}; gained=0; switched=0; rej={'league_too_small':0,'thin_team_history':0,'league_baseline_outlier':0}; eligible=0
    pool={}  # per market family: n qualified, hits, per label n/hits
    for r in rows:
        lp=r['lp']; mn=min(lp['thN'],lp['taN'])
        if r['stn']<8: rej['league_too_small']+=1; continue
        if mn<3: rej['thin_team_history']+=1; continue
        if not (1.2<=lp['avgGoals']<=6.5 and lp['avgHome']>=0.2 and lp['avgAway']>=0.2): rej['league_baseline_outlier']+=1; continue
        eligible+=1
        lv=by_league.get(r['key'],{})
        ok=[]
        for fam,sel,pk,tk in CANDS:
            p=r['P'][pk]
            c=lv.get(tk); v=None
            if c and c['n']>=10 and c['acc'] is not None: tier,vN=c['acc'],c['n']
            else: tier,vN=(overall[tk]['acc'] if overall[tk]['acc'] is not None else None),(overall[tk]['n'] or 0)
            p_adj=p+(tier-p)*(vN/(vN+8)) if (tier is not None and tier<p and vN>0) else p
            tv=th.get(tk)
            if tv is not None and p_adj>=tv:
                thin=mn<3 or vN<8; newlg=lp['thN']<5 or lp['taN']<5
                if not thin and not newlg and not r['res'] and not stale and p_adj>=0.65 and tier>=0.62: lab='High'
                elif p_adj>=0.58 and tier>=0.50: lab='Medium'
                else: lab='Low'
                y=SEL_OUTCOME[('1X2' if fam=='1X2' else tk, sel)](r['hs'],r['as_'])
                ok.append(dict(fam=fam,tk=tk,sel=sel,p_adj=p_adj,tier=tier,vN=vN,label=lab,y=1 if y else 0))
                g=pool.setdefault(tk,dict(n=0,hits=0,L={})); g['n']+=1; g['hits']+=y; gl=g['L'].setdefault(lab,dict(n=0,hits=0)); gl['n']+=1; gl['hits']+=y
        ok.sort(key=lambda c:-c['p_adj'])
        b=ok[0] if ok else None
        if b:
            best_dist[(b['fam'],b['sel'],b['label'])]=best_dist.get((b['fam'],b['sel'],b['label']),0)+1
    return dict(best_dist=best_dist,pool=pool,rej=rej,eligible=eligible)
cur=analyse(TH_CUR); wide=analyse(TH_WIDE)
# match-level deltas
def bestmap(th):
    out={}
    for r in rows:
        lp=r['lp']; mn=min(lp['thN'],lp['taN'])
        if r['stn']<8 or mn<3 or not (1.2<=lp['avgGoals']<=6.5 and lp['avgHome']>=0.2 and lp['avgAway']>=0.2): continue
        lv=by_league.get(r['key'],{}); ok=[]
        for fam,sel,pk,tk in CANDS:
            p=r['P'][pk]
            c=lv.get(tk)
            if c and c['n']>=10 and c['acc'] is not None: tier,vN=c['acc'],c['n']
            else: tier,vN=overall[tk]['acc'],(overall[tk]['n'] or 0)
            p_adj=p+(tier-p)*(vN/(vN+8)) if (tier is not None and tier<p and vN>0) else p
            tv=th.get(tk)
            if tv is not None and p_adj>=tv: ok.append((p_adj,fam,tk,sel))
        out[id(r)]=max(ok) if ok else None
    return out
bm_c,bm_w=bestmap(TH_CUR),bestmap(TH_WIDE)
gained=sum(1 for k in bm_c if bm_c[k] is None and bm_w[k] is not None)
switched=sum(1 for k in bm_c if bm_c[k] and bm_w[k] and bm_c[k][1]=='O/U' and bm_w[k][1]!='O/U')
pool_cur=sum(g['n'] for g in cur['pool'].values()); pool_wide=sum(g['n'] for g in wide['pool'].values())
out=dict(stored_check_pass=ok,store_days=len(dates),store_first=dates[0],store_last=store_last,stored_total=sum(len(v) for v in td.values()),
 graded=len(rows),stale=stale,identity_excluded=identity_excluded,branches=branch_count,
 current=cur,wide=wide,gained=gained,switched=switched,pool_cur=pool_cur,pool_wide=pool_wide,
 overall=overall)
def jk(o):
    if isinstance(o,dict): return {str(k):jk(v) for k,v in o.items()}
    if isinstance(o,list): return [jk(v) for v in o]
    return o
json.dump(jk(out),open('_dryrun/extra-markets.json','w'),indent=1,default=str)
print('stored_check_pass',ok)
print('store',len(dates),'days',dates[0],'..',store_last,'graded',len(rows),'eligible',cur['eligible'])
print('CURRENT best dist:',{str(k):v for k,v in sorted(cur['best_dist'].items(),key=lambda x:-x[1])})
print('WIDENED best dist:',{str(k):v for k,v in sorted(wide['best_dist'].items(),key=lambda x:-x[1])})
print('gained',gained,'switched',switched,'pool cur',pool_cur,'pool wide',pool_wide)
for tk in ('1X2','DC1X','DC12','DCX2','O1.5','O2.5','U2.5','U3.5','BTTS'):
    g=wide['pool'].get(tk)
    if g: print('POOL',tk,'n',g['n'],'hits',g['hits'],'rate',round(g['hits']/g['n'],3) if g['n'] else None,'labels',{k:(v['n'],round(v['hits']/v['n'],3) if v['n'] else None) for k,v in g['L'].items()})
