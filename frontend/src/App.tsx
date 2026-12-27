import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import * as api from './api';
import type { Release, ReleaseSummary, Status } from './api';

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' });
const formatDate = (iso: string) => dateFormat.format(new Date(iso));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function useHash() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return hash;
}

export function App() {
  const hash = useHash();
  const id = hash.match(/^#\/releases\/(.+)$/)?.[1];
  let page = <ReleaseList />;
  if (hash === '#/new') page = <NewRelease />;
  else if (id) page = <ReleaseDetail key={id} id={id} />;

  return (
    <main>
      <header>
        <h1>ReleaseCheck</h1>
        <p>Your all-in-one release checklist tool</p>
      </header>
      <section className="card">{page}</section>
    </main>
  );
}

function Bar({ current, children }: { current?: string; children?: ReactNode }) {
  return (
    <div className="bar">
      <nav aria-label="Breadcrumb">
        {current ? (
          <>
            <a href="#/">All releases</a>
            <span aria-hidden="true">›</span>
            <span aria-current="page">{current}</span>
          </>
        ) : (
          <span aria-current="page">All releases</span>
        )}
      </nav>
      {children}
    </div>
  );
}

function StatusBadge({ status }: { status: Status }) {
  return <span className={`status ${status}`}>{status}</span>;
}

function ErrorMessage({ children }: { children: string }) {
  return children ? (
    <p className="error" role="alert">
      {children}
    </p>
  ) : null;
}

const confirmDelete = (name: string) => window.confirm(`Delete "${name}"? This cannot be undone.`);

function ReleaseList() {
  const [releases, setReleases] = useState<ReleaseSummary[]>();
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let active = true;
    api.listReleases(0).then(
      (page) => {
        if (!active) return;
        setReleases(page.releases);
        setHasMore(page.hasMore);
      },
      (reason) => active && setError(messageOf(reason)),
    );
    return () => {
      active = false;
    };
  }, []);

  async function loadMore() {
    const loaded = releases ?? [];
    setLoadingMore(true);
    setError('');
    try {
      const page = await api.listReleases(loaded.length);
      // Pages can overlap if releases were added since the last one loaded.
      setReleases((list = []) => {
        const known = new Set(list.map((item) => item.id));
        return [...list, ...page.releases.filter((item) => !known.has(item.id))];
      });
      setHasMore(page.hasMore);
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  async function remove(release: ReleaseSummary) {
    if (!confirmDelete(release.name)) return;
    setDeleting(release.id);
    setError('');
    try {
      await api.deleteRelease(release.id);
      setReleases((list) => list?.filter((item) => item.id !== release.id));
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setDeleting('');
    }
  }

  return (
    <>
      <Bar>
        <a className="button" href="#/new">
          New release
        </a>
      </Bar>
      <ErrorMessage>{error}</ErrorMessage>
      {!releases && !error && <p className="message">Loading releases…</p>}
      {releases?.length === 0 && !hasMore && (
        <p className="message">No releases yet. Create the first one to start its checklist.</p>
      )}
      {!!releases?.length && (
        <table>
          <thead>
            <tr>
              <th scope="col">Release</th>
              <th scope="col">Date</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {releases.map((release) => (
              <tr key={release.id}>
                <td className="name">{release.name}</td>
                <td>{formatDate(release.date)}</td>
                <td>
                  <StatusBadge status={release.status} />
                </td>
                <td className="actions">
                  <a href={`#/releases/${release.id}`} aria-label={`View ${release.name}`}>
                    View
                  </a>
                  <button
                    className="link"
                    disabled={deleting === release.id}
                    onClick={() => remove(release)}
                    aria-label={`Delete ${release.name}`}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {hasMore && (
        <div className="more">
          <button className="button" disabled={loadingMore || !!deleting} onClick={loadMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
    </>
  );
}

function NewRelease() {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      const id = await api.createRelease({
        name: String(form.get('name')),
        date: new Date(String(form.get('date'))).toISOString(),
        additionalInfo: String(form.get('additionalInfo')),
      });
      window.location.replace(`#/releases/${id}`);
    } catch (reason) {
      setError(messageOf(reason));
      setSaving(false);
    }
  }

  return (
    <>
      <Bar current="New release" />
      <form className="content" onSubmit={submit}>
        <div className="fields">
          <label>
            Release
            <input name="name" required autoFocus placeholder="Version 1.0.1" />
          </label>
          <label>
            Due date
            <input name="date" type="datetime-local" required />
          </label>
        </div>
        <label>
          Additional remarks / tasks (optional)
          <textarea
            name="additionalInfo"
            rows={6}
            placeholder="Please enter any other important notes for the release"
          />
        </label>
        <ErrorMessage>{error}</ErrorMessage>
        <div className="footer">
          <button className="button" disabled={saving}>
            {saving ? 'Creating…' : 'Create release'}
          </button>
        </div>
      </form>
    </>
  );
}

function ReleaseDetail({ id }: { id: string }) {
  const [release, setRelease] = useState<Release | null>();
  const [info, setInfo] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api.getRelease(id).then(
      (loaded) => {
        if (!active) return;
        setRelease(loaded);
        setInfo(loaded?.additionalInfo ?? '');
      },
      (reason) => active && setError(messageOf(reason)),
    );
    return () => {
      active = false;
    };
  }, [id]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(messageOf(reason));
    } finally {
      setBusy(false);
    }
  }

  if (!release) {
    return (
      <>
        <Bar current="Release" />
        <ErrorMessage>{error}</ErrorMessage>
        {!error && (
          <p className="message">
            {release === null ? 'This release does not exist.' : 'Loading release…'}
          </p>
        )}
      </>
    );
  }

  const unsaved = info.trim() !== (release.additionalInfo ?? '');

  return (
    <>
      <Bar current={release.name}>
        <button
          className="button"
          disabled={busy}
          onClick={() =>
            confirmDelete(release.name) &&
            run(async () => {
              await api.deleteRelease(id);
              window.location.replace('#/');
            })
          }
        >
          Delete
        </button>
      </Bar>
      <div className="content">
        <dl>
          <div>
            <dt>Due date</dt>
            <dd>{formatDate(release.date)}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>
              <StatusBadge status={release.status} />
            </dd>
          </div>
        </dl>
        <fieldset aria-busy={busy}>
          <legend>Steps</legend>
          {release.steps.map((step) => (
            <label className="step" key={step.id}>
              <input
                type="checkbox"
                checked={step.completed}
                onChange={() =>
                  !busy &&
                  run(async () =>
                    setRelease(await api.setStepCompleted(id, step.id, !step.completed)),
                  )
                }
              />
              {step.label}
            </label>
          ))}
        </fieldset>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => setRelease(await api.updateAdditionalInfo(id, info)));
          }}
        >
          <label>
            Additional remarks / tasks
            <textarea
              rows={6}
              value={info}
              onChange={(event) => setInfo(event.target.value)}
              placeholder="Please enter any other important notes for the release"
            />
          </label>
          <ErrorMessage>{error}</ErrorMessage>
          <div className="footer">
            <span role="status">{unsaved ? 'Unsaved notes' : 'All changes saved'}</span>
            <button className="button" disabled={busy || !unsaved}>
              Save
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
