import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { AuthProvider } from '@shared/ipc';

interface Choice { id: string; label: string; localExcluded?: boolean; active?: boolean }
interface Pool { choices: Choice[]; ids: string[]; selected: string; active: string | null }

export function HostAccountPicker({ hostId = '', name, agent }: {
  hostId?: string; name: string; agent: AuthProvider;
}): JSX.Element {
  const [pool, setPool] = useState<Pool | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const provider = agent === 'claude' ? 'Claude' : 'Codex';

  async function open(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const master = (await window.popbot[agent === 'claude' ? 'claudeAccounts' : 'codexAccounts'].list()).accounts;
      const remote = hostId ? (await window.popbot.bots.list(true)).find(h => h.hostId === hostId) : undefined;
      const info = remote?.accounts?.[agent];
      if (hostId && (!remote?.reachable || !info)) throw new Error('Connect to an updated host to manage its accounts.');
      const current = master.find(a => a.active);
      setPool({
        choices: [...master, ...(info?.choices.filter(a => a.id.startsWith('host:')) ?? [])],
        ids: info?.allowed ?? master.filter(a => !a.localExcluded).map(a => a.id),
        selected: info?.selected ?? current?.id ?? 'local',
        active: info ? info.active : current?.label ?? null,
      });
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }

  async function save(): Promise<void> {
    if (!pool) return;
    setBusy(true);
    try {
      const res = await window.popbot.hosts.account(hostId, agent, pool.selected, pool.ids);
      if (!res.ok) throw new Error(res.error);
      setPool(null);
      setError('');
    } catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  }

  const close = (): void => { if (!busy) { setPool(null); setError(''); } };
  return <>
    <button type="button" className="btn ghost sm" title={`Manage ${provider} accounts on ${name}`} disabled={busy} onClick={() => void open()}>
      <i className="fa-solid fa-user-gear" /> {provider}
    </button>
    {(pool || error) && createPortal(<>
      <div className="scrim" onClick={close} />
      <div className="modal bot-form host-account-form" role="dialog" aria-label={`${name} accounts`} onKeyDown={e => { if (e.key === 'Escape') close(); }}>
        <div className="modal-head"><h2>{name} · {provider}</h2></div>
        <div className="modal-body bot-form-body">
          {pool && <>
            <div className="bot-form-hint">All {provider} chats and loops on this machine use one active account. Currently using {pool.active ?? 'the machine’s CLI login'}.</div>
            <div className="bot-form-triggers-head">Allowed accounts</div>
            {!pool.choices.length && <p>Add accounts in Preferences or configure them on this host.</p>}
            {pool.choices.map(a => {
              const checked = pool.ids.includes(a.id);
              const local = a.id.startsWith('host:');
              return <label className="loop-check" key={a.id}><input type="checkbox" checked={checked} onChange={() => {
                const ids = checked ? pool.ids.filter(id => id !== a.id) : [...pool.ids.filter(id => id.startsWith('host:') === local), a.id];
                setPool({ ...pool, ids, selected: ids.includes(pool.selected) ? pool.selected : ids[0] ?? 'local' });
              }} />{a.label} {local && <small>Only on this host</small>}</label>;
            })}
            <div className="field"><label>Active account</label>
              <select className="input" value={pool.selected} onChange={e => setPool({ ...pool, selected: e.target.value })}>
                <option value="local">Machine CLI login</option>
                {pool.choices.filter(a => pool.ids.includes(a.id)).map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </div>
            <div className="bot-form-hint">Failover is limited to the checked accounts. {hostId && (pool.selected === 'local'
              ? 'The CLI login uses no desktop credentials.'
              : pool.selected.startsWith('host:') ? 'These accounts stay on this machine.' : 'Saving sends the checked accounts’ access tokens to this host. Only select hosts you trust.')}</div>
          </>}
          {error && <div className="bot-form-verdict error" role="alert">{error}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={close}>Cancel</button>
          {pool && <button className="btn primary" disabled={busy || (pool.selected !== 'local' && !pool.choices.some(a => a.id === pool.selected))} onClick={() => void save()}>Save for {name}</button>}
        </div>
      </div>
    </>, document.body)}
  </>;
}
