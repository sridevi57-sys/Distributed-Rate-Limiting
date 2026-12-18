import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend } from 'recharts';

const profiles = {
  'Normal user': { rps: 1, duration: 30, concurrency: 1, label: 'legitimate' },
  'Legitimate high volume': { rps: 2, duration: 30, concurrency: 2, label: 'legitimate' },
  'Sudden burst': { rps: 20, duration: 3, concurrency: 5, label: 'abusive' },
  'Repeated endpoint': { rps: 5, duration: 30, concurrency: 3, label: 'abusive' },
  'Sustained abusive': { rps: 12, duration: 45, concurrency: 5, label: 'abusive' },
};
const makeClient = (index, profile = 'Normal user') => ({ identity: 'client-' + index, endpoint: '/hello', ...profiles[profile] });
function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  URL.revokeObjectURL(url);
}
const exportCsv = rows => {
  if (!rows.length) return '';
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const quote = value => '"' + String(value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : value).replaceAll('"', '""') + '"';
  return [keys.join(','), ...rows.map(row => keys.map(k => quote(row[k])).join(','))].join('\n');
};
export default function Traffic({ api, experiment = false }) {
  const storageKey = experiment ? 'bg_experiment' : 'bg_playground';
  const [clients, setClients] = useState(() => experiment ? [makeClient(1, 'Normal user'), makeClient(2, 'Sustained abusive')] : [makeClient(1)]);
  const [job, setJob] = useState(null);
  const [id, setId] = useState(() => sessionStorage.getItem(storageKey));
  const [error, setError] = useState('');
  const [repetitions, setRepetitions] = useState(3);
  const [recoverySeconds, setRecoverySeconds] = useState(0);
  const running = job?.status === 'running';
  useEffect(() => {
    if (!id) return;
    let live = true;
    let timer;
    const poll = async () => {
      try {
        const { data } = await api.get('/traffic/' + id);
        if (!live) return;
        setJob(data); setError('');
        if (data.status === 'running') timer = setTimeout(poll, 2000);
      } catch (err) { if (live) { setError(err.response?.data?.error || 'Could not read workload'); if (err.response?.status !== 404) timer = setTimeout(poll, 5000); } }
    };
    poll();
    return () => { live = false; clearTimeout(timer); };
  }, [id, api]);
  const update = (i, values) => setClients(old => old.map((c, n) => n === i ? { ...c, ...values } : c));
  async function start() {
    setError('');
    try {
      const { data } = await api.post('/traffic', { clients, experiment, repetitions, recoverySeconds });
      setJob(data); setId(data.id); sessionStorage.setItem(storageKey, data.id);
    } catch (err) { setError(err.response?.data?.error || 'Could not start'); }
  }
  async function stop() {
    try { await api.post('/traffic/' + id + '/stop'); } catch (err) { setError(err.response?.data?.error || 'Could not stop'); }
  }
  const results = job?.results || [];
  const metrics = ['legitimateAcceptance','abusiveRejection','falsePositive','falseNegative'];
  const variability = ['static','adaptive'].flatMap(mode => metrics.map(metric => {
    const values = results.filter(r => r.mode === mode && r[metric] != null).map(r => r[metric]*100);
    const mean = values.length ? values.reduce((a,b)=>a+b,0)/values.length : null;
    const deviation = values.length>1 ? Math.sqrt(values.reduce((a,b)=>a+(b-mean)**2,0)/(values.length-1)) : null;
    return { mode, metric, mean, deviation, count:values.length };
  }));
  const chart = metrics.map(metric => {
    const row = { metric };
    for (const mode of ['static','adaptive']) {
      const values = results.filter(r => r.mode === mode && r[metric] != null).map(r => r[metric] * 100);
      if (values.length) row[mode] = values.reduce((a,b) => a+b,0)/values.length;
    }
    return row;
  });
  return <div className="space-y-5"><div><h1 className="text-2xl font-bold">{experiment ? 'Research Experiments' : 'Traffic Playground'}</h1><p className="mt-1 text-sm text-slate-400">Real requests through the distributed backend · maximum 4 clients and 30 total requests per second</p></div>
    <div className="card space-y-4">{clients.map((client,i) => <div key={i} className="grid gap-3 border-b border-line pb-4 sm:grid-cols-3 lg:grid-cols-7">
      <label className="text-xs">Identity<input className="input mt-1" disabled={running} value={client.identity} onChange={e=>update(i,{identity:e.target.value})}/></label>
      <label className="text-xs">Profile<select className="input mt-1" disabled={running} onChange={e=>update(i,profiles[e.target.value])} defaultValue={experiment && i===1?'Sustained abusive':'Normal user'}>{Object.keys(profiles).map(p=><option key={p}>{p}</option>)}</select></label>
      <label className="text-xs">Endpoint<select className="input mt-1" disabled={running} value={client.endpoint} onChange={e=>update(i,{endpoint:e.target.value})}><option>/hello</option><option>/expensive</option></select></label>
      {[['rps','RPS'],['duration','Seconds'],['concurrency','Concurrency']].map(([k,label])=><label className="text-xs" key={k}>{label}<input className="input mt-1" type="number" min="1" max={{rps:20,duration:120,concurrency:5}[k]} disabled={running} value={client[k]} onChange={e=>update(i,{[k]:Number(e.target.value)})}/></label>)}
      <div><label className="text-xs">Label<select className="input mt-1" value={client.label} disabled={running} onChange={e=>update(i,{label:e.target.value})}><option>legitimate</option><option>abusive</option></select></label><button className="mt-2 text-xs text-rose-300" disabled={running || clients.length===1} onClick={()=>setClients(old=>old.filter((_,n)=>n!==i))}>Remove</button></div>
    </div>)}
    <div className="flex flex-wrap gap-3 items-center"><button className="button-muted" disabled={running || clients.length>=4} onClick={()=>setClients(old=>[...old,makeClient(Date.now())])}>Add client</button>{experiment && <label className="text-sm">Repetitions <input className="input ml-2 max-w-24" type="number" min="1" max="5" value={repetitions} disabled={running} onChange={e=>setRepetitions(Number(e.target.value))}/></label>}{experiment && <label className="text-sm">Recovery probes (seconds) <input className="input max-w-24" type="number" min="0" max="180" step="5" value={recoverySeconds} disabled={running} onChange={e=>setRecoverySeconds(Number(e.target.value))}/></label>}<button className="button" disabled={running} onClick={start}>Start</button><button className="button-muted" disabled={!running} onClick={stop}>Stop</button><button className="button-muted" disabled={running} onClick={()=>{setId(null);setJob(null);sessionStorage.removeItem(storageKey);setError('');}}>Reset</button><span className="text-sm text-accent">{job?.status}</span></div>{(error || job?.error) && <p className="text-rose-300">{error || job.error}</p>}</div>
    {job && <><div className="card flex gap-5 flex-wrap"><strong>{job.rows.length} requests</strong><span>{job.rows.filter(r=>r.status===200).length} accepted</span><span>{job.rows.filter(r=>r.status===429).length} limited</span><button className="button-muted" onClick={()=>download('behaviorguard.json',JSON.stringify(job,null,2),'application/json')}>JSON</button><button className="button-muted" onClick={()=>download('behaviorguard.csv',exportCsv(job.rows),'text/csv')}>Requests CSV</button>{experiment&&<button className="button-muted" onClick={()=>download('behaviorguard-results.csv',exportCsv(results),'text/csv')}>Results CSV</button>}</div>
    {experiment && results.length>0 && <div className="card"><h2 className="mb-4 font-semibold">Mean outcomes (%)</h2><div className="h-64"><ResponsiveContainer><BarChart data={chart}><XAxis dataKey="metric" stroke="#94a3b8"/><YAxis domain={[0,100]}/><Tooltip/><Legend/><Bar dataKey="static" fill="#a78bfa"/><Bar dataKey="adaptive" fill="#31d6b2"/></BarChart></ResponsiveContainer></div><div className="table-wrap mb-4"><table><thead><tr><th>Mode</th><th>Metric</th><th>Mean (%)</th><th>Sample SD (%)</th><th>Trials</th></tr></thead><tbody>{variability.map(v=><tr key={v.mode+v.metric}><td>{v.mode}</td><td>{v.metric}</td><td>{v.mean?.toFixed(2)??'—'}</td><td>{v.deviation?.toFixed(2)??'—'}</td><td>{v.count}</td></tr>)}</tbody></table></div><div className="table-wrap"><table><thead><tr>{Object.keys(results[0]).map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>{results.map((r,i)=><tr key={i}>{Object.values(r).map((v,j)=><td key={j}>{typeof v==='number'?v.toFixed(2):v??'—'}</td>)}</tr>)}</tbody></table></div></div>}
    <div className="table-wrap"><div className="p-4 font-semibold">Live request decisions</div><table><thead><tr>{['Client','Mode','Status','Risk','Quota','Remaining','Latency','Instance','Decision'].map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>{job.rows.slice(-100).reverse().map((r,i)=><tr key={i}><td>{r.client}</td><td>{r.mode}</td><td>{r.status || 'Error'}</td><td>{r.previousRisk} → {r.risk}</td><td>{r.baseQuota} → {r.quota}</td><td>{r.remaining}</td><td>{r.latencyMs} ms</td><td>{r.instance}</td><td>{r.reason} · {r.recovery}<div className="text-xs text-slate-400">{r.signals?.map(s=>s.reason+' +'+s.points).join(', ')}</div></td></tr>)}</tbody></table></div></>}
  </div>;
}
