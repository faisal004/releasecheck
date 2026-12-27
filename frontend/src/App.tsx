import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import * as api from './api';
import type { Release, ReleaseSummary, Status } from './api';

const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const relativeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const formatDate = (iso: string) => dateFormat.format(new Date(iso));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** How far away the due date is, counted in calendar days. */
function dueIn(iso: string): string {
  const midnight = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(new Date(iso)) - midnight(new Date())) / 86_400_000);
  if (Math.abs(days) < 14) return relativeFormat.format(days, 'day');
  if (Math.abs(days) < 60) return relativeFormat.format(Math.round(days / 7), 'week');
  if (Math.abs(days) < 730) return relativeFormat.format(Math.round(days / 30.4), 'month');
  return relativeFormat.format(Math.round(days / 365), 'year');
}

function useHash() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  return hash;
}

function useTitle(title: string) {
  useEffect(() => {
    document.title = title ? `${title} · ReleaseCheck` : 'ReleaseCheck';
  }, [title]);
}

export function App() {
  const hash = useHash();
  const id = hash.match(/^#\/releases\/(.+)$/)?.[1];
  let page = <ReleaseList />;
  if (hash === '#/new') page = <NewRelease />;
  else if (id) page = <ReleaseDetail key={id} id={id} />;

  return (
    <>
      <header className="site">
        <a className="brand" href="#/">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect width="24" height="24" rx="6" />
            <path d="m6.5 12.5 3.5 3.5 7.5-8" />
          </svg>
          ReleaseCheck
        </a>
        <p>Your all-in-one release checklist tool</p>
      </header>
      <main>{page}</main>
    </>
  );
}

function BackLink() {
  return (
    <a className="back" href="#/">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M10 3 5 8l5 5" />
      </svg>
      All releases
    </a>
  );
}

const STATUS_LABELS: Record<Status, string> = {
  planned: 'Planned',
  ongoing: 'Ongoing',
  done: 'Done',
};

function StatusBadge({ status }: { status: Status }) {
  return (
    <span className={`status ${status}`}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        {status === 'ongoing' && <path className="half" d="M8 4.5a3.5 3.5 0 0 1 0 7z" />}
        {status === 'done' && <path d="m5.3 8.2 1.9 1.9 3.5-3.9" />}
      </svg>
      {STATUS_LABELS[status]}
    </span>
  );
}

function DueDate({ date, status }: { date: string; status: Status }) {
  const late = status !== 'done' && new Date(date) < new Date();
  return (
    <span className="due">
      <time dateTime={date}>{formatDate(date)}</time>
      {status !== 'done' && (
        <span className={late ? 'late' : undefined}>
          {late ? `Overdue, was due ${dueIn(date)}` : `Due ${dueIn(date)}`}
        </span>
      )}
    </span>
  );
}

function ErrorMessage({ children, onRetry }: { children: string; onRetry?: () => void }) {
  return children ? (
    <div className="error" role="alert">
      <span>{children}</span>
      {onRetry && (
        <button className="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  ) : null;
}

function Loading({ label, rows }: { label: string; rows: number }) {
  return (
    <div className="card loading" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <i key={i} />
      ))}
    </div>
  );
}

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** Asks before deleting. It stays open with the error if deleting fails. */
function DeleteDialog(props: { name: string; onDelete: () => Promise<void>; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  async function confirm() {
    setDeleting(true);
    setError('');
    try {
      await props.onDelete();
    } catch (reason) {
      setError(messageOf(reason));
      setDeleting(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="delete-title"
      onCancel={(event) => deleting && event.preventDefault()}
      onClose={props.onClose}
      onClick={(event) => {
        if (event.target === dialog.current && !deleting) dialog.current.close();
      }}
    >
      <div>
        <h2 id="delete-title">Delete “{props.name}”?</h2>
        <p>Its checklist and notes are deleted too. This cannot be undone.</p>
        <ErrorMessage>{error}</ErrorMessage>
        <div className="buttons">
          <button className="button" disabled={deleting} onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="button danger" disabled={deleting} onClick={confirm}>
            {deleting ? 'Deleting…' : 'Delete release'}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function ReleaseList() {
  const [releases, setReleases] = useState<ReleaseSummary[]>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState<ReleaseSummary>();
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  useTitle('');

  useEffect(() => {
    let active = true;
    setError('');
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
  }, [attempt]);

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

  return (
    <>
      <div className="heading">
        <h1>Releases</h1>
        <a className="button primary" href="#/new">
          New release
        </a>
      </div>
      {!releases && !error && <Loading label="Loading releases" rows={5} />}
      {releases?.length === 0 && !hasMore && (
        <Empty title="No releases yet">
          <p>Create your first release to get its checklist, from merged pull requests to production.</p>
        </Empty>
      )}
      {!!releases?.length && (
        <ul className="card releases">
          {releases.map((release) => (
            <li key={release.id}>
              <a href={`#/releases/${release.id}`}>
                <span className="name">{release.name}</span>
                <DueDate date={release.date} status={release.status} />
                <StatusBadge status={release.status} />
              </a>
              <button
                className="icon"
                onClick={() => setDeleting(release)}
                aria-label={`Delete ${release.name}`}
                title="Delete"
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.5 4.5h11M6 4.5v-2h4v2M4 4.5l.6 9h6.8l.6-9M6.7 7.2v3.6M9.3 7.2v3.6" />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      )}
      <ErrorMessage onRetry={releases ? undefined : () => setAttempt(attempt + 1)}>
        {error}
      </ErrorMessage>
      {hasMore && (
        <div className="more">
          <button className="button" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        </div>
      )}
      {deleting && (
        <DeleteDialog
          name={deleting.name}
          onClose={() => setDeleting(undefined)}
          onDelete={async () => {
            await api.deleteRelease(deleting.id);
            setReleases((list) => list?.filter((item) => item.id !== deleting.id));
            setDeleting(undefined);
          }}
        />
      )}
    </>
  );
}

function NewRelease() {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useTitle('New release');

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
      <BackLink />
      <div className="heading">
        <h1>New release</h1>
      </div>
      <form className="card form" onSubmit={submit}>
        <div className="fields">
          <label>
            Name
            <input name="name" required autoFocus autoComplete="off" placeholder="Version 1.0.1" />
          </label>
          <label>
            Due date
            <input name="date" type="datetime-local" required />
          </label>
        </div>
        <label>
          <span>
            Notes <small>Optional</small>
          </span>
          <textarea
            name="additionalInfo"
            rows={5}
            placeholder="Extra tasks, links or remarks for this release"
          />
        </label>
        <ErrorMessage>{error}</ErrorMessage>
        <div className="buttons">
          <a className="button" href="#/">
            Cancel
          </a>
          <button className="button primary" disabled={saving}>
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
  const [attempt, setAttempt] = useState(0);
  const [stepError, setStepError] = useState('');
  const [infoError, setInfoError] = useState('');
  const [savingInfo, setSavingInfo] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const savedSteps = useRef<Release['steps']>([]);
  const queue = useRef(Promise.resolve());
  useTitle(release?.name ?? 'Release');

  useEffect(() => {
    let active = true;
    setError('');
    api.getRelease(id).then(
      (loaded) => {
        if (!active) return;
        savedSteps.current = loaded?.steps ?? [];
        setRelease(loaded);
        setInfo(loaded?.additionalInfo ?? '');
      },
      (reason) => active && setError(messageOf(reason)),
    );
    return () => {
      active = false;
    };
  }, [id, attempt]);

  if (!release) {
    return (
      <>
        <BackLink />
        <ErrorMessage onRetry={() => setAttempt(attempt + 1)}>{error}</ErrorMessage>
        {release === null && (
          <Empty title="Release not found">
            <p>It may have been deleted.</p>
          </Empty>
        )}
        {release === undefined && !error && <Loading label="Loading release" rows={7} />}
      </>
    );
  }

  function showStep(stepId: string, completed: boolean) {
    setRelease(
      (current) =>
        current && {
          ...current,
          steps: current.steps.map((step) => (step.id === stepId ? { ...step, completed } : step)),
        },
    );
  }

  // The tick shows at once. Requests go one at a time, so quick clicks are saved in
  // order, and a step that fails to save goes back to what the server has.
  function setStep(stepId: string, completed: boolean) {
    setStepError('');
    showStep(stepId, completed);
    queue.current = queue.current.then(async () => {
      try {
        savedSteps.current = (await api.setStepCompleted(id, stepId, completed)).steps;
      } catch (reason) {
        showStep(stepId, savedSteps.current.some((step) => step.id === stepId && step.completed));
        setStepError(messageOf(reason));
      }
    });
  }

  async function saveInfo(event: FormEvent) {
    event.preventDefault();
    setSavingInfo(true);
    setInfoError('');
    try {
      const { additionalInfo } = await api.updateAdditionalInfo(id, info);
      setRelease((current) => current && { ...current, additionalInfo });
    } catch (reason) {
      setInfoError(messageOf(reason));
    } finally {
      setSavingInfo(false);
    }
  }

  const total = release.steps.length;
  const completed = release.steps.filter((step) => step.completed).length;
  // Same rule as the API, so the status changes together with the tick.
  const status: Status = !completed ? 'planned' : completed === total ? 'done' : 'ongoing';
  const unsaved = info.trim() !== (release.additionalInfo ?? '');

  return (
    <>
      <BackLink />
      <div className="heading">
        <div>
          <h1>{release.name}</h1>
          <div className="facts">
            <StatusBadge status={status} />
            <DueDate date={release.date} status={status} />
          </div>
        </div>
        <button className="button delete" onClick={() => setDeleting(true)}>
          Delete
        </button>
      </div>

      <section className="card" aria-labelledby="steps-title">
        <div className="progress">
          <h2 id="steps-title">Checklist</h2>
          <span role="status">
            {completed === total ? 'All steps done' : `${completed} of ${total} done`}
          </span>
          <div className="track" aria-hidden="true">
            <i className={status} style={{ transform: `scaleX(${completed / total})` }} />
          </div>
        </div>
        <ErrorMessage>{stepError}</ErrorMessage>
        <ul className="steps">
          {release.steps.map((step) => (
            <li key={step.id}>
              <label>
                <input
                  type="checkbox"
                  checked={step.completed}
                  onChange={(event) => setStep(step.id, event.target.checked)}
                />
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m5.5 10.5 3 3 6-7" pathLength="1" />
                </svg>
                <span>{step.label}</span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <form className="card form" onSubmit={saveInfo}>
        <label>
          Notes
          <textarea
            rows={5}
            value={info}
            onChange={(event) => setInfo(event.target.value)}
            placeholder="Extra tasks, links or remarks for this release"
          />
        </label>
        <ErrorMessage>{infoError}</ErrorMessage>
        <div className="buttons">
          <span role="status">{unsaved ? 'Unsaved changes' : info.trim() ? 'Saved' : ''}</span>
          <button className="button primary" disabled={savingInfo || !unsaved}>
            {savingInfo ? 'Saving…' : 'Save notes'}
          </button>
        </div>
      </form>

      {deleting && (
        <DeleteDialog
          name={release.name}
          onClose={() => setDeleting(false)}
          onDelete={async () => {
            await api.deleteRelease(id);
            window.location.replace('#/');
          }}
        />
      )}
    </>
  );
}
