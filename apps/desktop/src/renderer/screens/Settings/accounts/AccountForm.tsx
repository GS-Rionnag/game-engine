import type { ClaudeAccount, ClaudeAccountInput, PickDirResponse } from "@ce/contracts";
import { AnimatePresence, motion } from "motion/react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../../../components/Button";
import { useMotionReduced } from "../../../theme/use-motion-reduced";
import {
  type AccountDraft,
  type CliChoice,
  draftFor,
  draftToInput,
  type EnvRow,
  type FolderChoice,
  type FormMode,
  hasErrors,
  isRenamedSecret,
  MAX_ENV_VARS,
  newEnvRow,
  renameEnvRow,
  validateDraft,
} from "./accounts-form-model";
import { plainError } from "./accounts-model";

const EASE_OUT_STRONG = [0.23, 1, 0.32, 1] as const;

export interface AccountFormProps {
  mode: FormMode;
  /** The account being edited or duplicated. */
  account?: ClaudeAccount;
  /** Every account id in use: a new account's id is made unique against these. */
  takenIds: string[];
  /** The native folder dialog (main). */
  pickDir: () => Promise<PickDirResponse>;
  /** Saves; rejects with main's reason, which the form shows in plain words. */
  onSave: (input: ClaudeAccountInput) => Promise<void>;
  /** Cancel or Esc. The opener puts focus back on the button that opened the form. */
  onCancel: () => void;
}

const FIELD =
  "h-8 w-full min-w-0 rounded-md border bg-surface-raised px-2.5 font-ui text-text text-ui shadow-1 transition-[border-color] duration-120 ease-out-strong placeholder:text-faint";
const fieldBorder = (invalid: boolean) =>
  invalid ? "border-danger" : "border-line hover:border-faint";

/**
 * Add, edit or duplicate a Claude account (M10 WO10.4d), inline in Settings → Accounts. Validation follows the
 * contract and says how to fix each problem. Secret values are write-only: a saved one shows as "••• saved" and can
 * be replaced (sent once) or cleared; it is never read back. A duplicate copies everything except secrets.
 */
export function AccountForm({
  mode,
  account,
  takenIds,
  pickDir,
  onSave,
  onCancel,
}: AccountFormProps) {
  const uid = useId();
  const reduced = useMotionReduced();
  const [draft, setDraft] = useState<AccountDraft>(() => draftFor(mode, account));
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [picking, setPicking] = useState(false);
  // The last folder chosen (or the edited account's own), so switching back to "existing" brings it back. A duplicate
  // starts with none: sharing the original's folder must be an explicit choice.
  const [lastPath, setLastPath] = useState<string | undefined>(() =>
    mode === "edit" && account && !account.managedConfigDir ? account.configDir : undefined,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  // Where focus goes after a row is added or removed (the new row's name, or Add variable).
  const focusRow = useRef<string | "add" | null>(null);

  useEffect(() => {
    alive.current = true;
    nameRef.current?.focus();
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const want = focusRow.current;
    if (!want) return;
    focusRow.current = null;
    const selector =
      want === "add" ? '[data-field="env-add"]' : `[data-row="${want}"] [data-field="env-name"]`;
    formRef.current?.querySelector<HTMLElement>(selector)?.focus();
  });

  const errors = useMemo(() => validateDraft(draft), [draft]);
  const show = (field: string) => submitted || touched.has(field);
  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set(t).add(field)));
  const update = (patch: Partial<AccountDraft>) => {
    setSaveError(undefined);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const updateRow = (key: string, patch: Partial<EnvRow>) => {
    setSaveError(undefined);
    setDraft((d) => ({ ...d, env: d.env.map((r) => (r.key === key ? { ...r, ...patch } : r)) }));
  };

  /** Opens the native folder dialog: only from the Choose button. Cancelled → nothing changes. */
  async function chooseFolder() {
    if (picking) return;
    setPicking(true);
    try {
      const { path } = await pickDir();
      if (!alive.current || !path) return;
      setLastPath(path);
      update({ folder: { kind: "existing", path } });
    } catch (error) {
      if (alive.current) setSaveError(plainError(error));
    } finally {
      if (alive.current) setPicking(false);
    }
  }

  /** Selecting an option only selects it (arrow keys move through them); the path comes from Choose, never typed. */
  function setFolder(kind: FolderChoice["kind"]) {
    update({
      folder: kind === "existing" ? { kind, ...(lastPath ? { path: lastPath } : {}) } : { kind },
    });
  }

  function renameRow(key: string, name: string) {
    setSaveError(undefined);
    setDraft((d) => ({ ...d, env: d.env.map((r) => (r.key === key ? renameEnvRow(r, name) : r)) }));
  }

  function addRow() {
    if (draft.env.length >= MAX_ENV_VARS) return;
    const row = newEnvRow();
    focusRow.current = row.key;
    update({ env: [...draft.env, row] });
  }

  function removeRow(key: string) {
    const index = draft.env.findIndex((r) => r.key === key);
    const next = draft.env.filter((r) => r.key !== key);
    focusRow.current = next[index]?.key ?? next[index - 1]?.key ?? "add";
    update({ env: next });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSubmitted(true);
    if (hasErrors(errors)) {
      // After React shows the messages, take focus to the first field that needs fixing.
      requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    const input = draftToInput(
      draft,
      mode === "edit" && account
        ? { mode: "edit", id: account.id, enabled: account.enabled, takenIds }
        : { mode: mode === "duplicate" ? "duplicate" : "add", takenIds },
    );
    setSaving(true);
    setSaveError(undefined);
    try {
      await onSave(input);
    } catch (error) {
      if (alive.current) setSaveError(plainError(error));
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
    // Handled here, so Settings' Esc-to-go-back leaves it alone.
    e.preventDefault();
    onCancel();
  }

  const title =
    mode === "add"
      ? "Add account"
      : mode === "edit"
        ? `Edit ${account?.displayName ?? "account"}`
        : `Duplicate ${account?.displayName ?? "account"}`;
  const hasSecrets = draft.env.some((r) => r.sensitive);
  const atMax = draft.env.length >= MAX_ENV_VARS;
  const needsFolder = draft.folder.kind === "existing" && !draft.folder.path;
  const nameError = show("displayName") ? errors.displayName : undefined;
  const folderError = show("folder") ? errors.folder : undefined;
  const cliError = show("cli") ? errors.cli : undefined;
  const swap = {
    initial: reduced ? (false as const) : { opacity: 0, y: -3 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, transition: { duration: reduced ? 0 : 0.15 } },
    transition: { duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG },
  };

  return (
    <form
      ref={formRef}
      noValidate
      aria-labelledby={`${uid}-title`}
      data-testid="account-form"
      data-mode={mode}
      onSubmit={submit}
      onKeyDown={onKeyDown}
      className="@container rounded-lg border border-line bg-surface px-5 pt-4 pb-4 shadow-1"
    >
      <h3 id={`${uid}-title`} className="m-0 truncate text-ui font-semibold text-text">
        {title}
      </h3>
      {mode === "duplicate" && (
        <p className="m-0 mt-1 text-ui-sm text-muted">
          Everything is copied except secrets and the folder. It gets its own id.
        </p>
      )}

      <div className="mt-4 flex flex-col gap-4">
        <Field label="Name" htmlFor={`${uid}-name`} error={nameError} errorId={`${uid}-name-error`}>
          <input
            ref={nameRef}
            id={`${uid}-name`}
            type="text"
            value={draft.displayName}
            maxLength={120}
            autoComplete="off"
            spellCheck={false}
            placeholder="Claude Work"
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? `${uid}-name-error` : undefined}
            data-testid="account-form-name"
            onChange={(e) => update({ displayName: e.target.value })}
            onBlur={() => touch("displayName")}
            className={`${FIELD} ${fieldBorder(Boolean(nameError))}`}
          />
        </Field>

        <Field
          label="Folder"
          labelId={`${uid}-folder-label`}
          error={folderError}
          errorId={`${uid}-folder-error`}
        >
          <Segmented
            name={`${uid}-folder`}
            labelledBy={`${uid}-folder-label`}
            value={draft.folder.kind}
            invalid={Boolean(folderError)}
            describedBy={folderError ? `${uid}-folder-error` : `${uid}-folder-hint`}
            onChange={(kind) => setFolder(kind as FolderChoice["kind"])}
            options={[
              { value: "managed", label: "Made by the app" },
              {
                value: "existing",
                label: "Use an existing folder",
                testId: "account-form-existing",
              },
              ...(account && !account.managedConfigDir && account.configDir === undefined
                ? [{ value: "inherited", label: "Claude's default folder" }]
                : []),
            ]}
          />
          <FolderHint
            id={`${uid}-folder-hint`}
            mode={mode}
            folder={draft.folder}
            account={account}
            picking={picking}
            onChoose={() => void chooseFolder()}
          />
        </Field>

        <Field
          label="Claude Code"
          labelId={`${uid}-cli-label`}
          error={cliError}
          errorId={`${uid}-cli-error`}
        >
          <Segmented
            name={`${uid}-cli`}
            labelledBy={`${uid}-cli-label`}
            value={draft.cli.kind}
            onChange={(kind) => {
              update({ cli: { ...draft.cli, kind: kind as CliChoice["kind"] } });
              if (kind === "custom") {
                requestAnimationFrame(() => document.getElementById(`${uid}-cli-path`)?.focus());
              }
            }}
            options={[
              { value: "auto", label: "Automatic" },
              { value: "custom", label: "Custom path" },
            ]}
          />
          {draft.cli.kind === "auto" ? (
            <p className="m-0 mt-1.5 text-ui-sm text-muted">
              The app finds Claude Code on this computer.
            </p>
          ) : (
            <input
              id={`${uid}-cli-path`}
              type="text"
              value={draft.cli.path}
              autoComplete="off"
              spellCheck={false}
              placeholder="C:\tools\claude\claude.exe"
              aria-labelledby={`${uid}-cli-label`}
              aria-invalid={cliError ? true : undefined}
              aria-describedby={cliError ? `${uid}-cli-error` : undefined}
              data-testid="account-form-cli-path"
              onChange={(e) => update({ cli: { kind: "custom", path: e.target.value } })}
              onBlur={() => touch("cli")}
              className={`${FIELD} mt-2 ${fieldBorder(Boolean(cliError))}`}
            />
          )}
        </Field>

        <fieldset className="m-0 min-w-0 border-0 p-0">
          <legend className="flex w-full items-baseline justify-between gap-3 p-0 text-ui-sm font-medium text-text">
            <span>Environment variables</span>
            {draft.env.length > 0 && (
              <span className="font-normal text-muted tabular-nums">
                {draft.env.length} of {MAX_ENV_VARS}
              </span>
            )}
          </legend>
          <p className="m-0 mt-1 text-ui-sm text-muted">
            Passed to Claude Code for this account only. Mark keys and tokens as secret: they're
            encrypted and never shown again.
          </p>
          {mode === "duplicate" && hasSecrets && (
            <p
              data-testid="account-form-secrets-note"
              className="m-0 mt-2 rounded-md bg-accent-wash px-3 py-2 text-ui-sm text-text"
            >
              Secrets aren't copied. Type each one again for the new account.
            </p>
          )}

          {draft.env.length > 0 && (
            <div className="mt-3">
              {/* Column labels for sighted users; every field carries its own label. */}
              <div
                aria-hidden
                className="mb-1.5 hidden grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_auto_1.75rem] gap-x-2 text-micro font-semibold text-muted uppercase @lg:grid"
              >
                <span>Name</span>
                <span>Value</span>
                <span>Secret</span>
                <span />
              </div>
              <ul
                aria-label="Environment variables"
                className="m-0 flex list-none flex-col gap-2 p-0"
              >
                <AnimatePresence initial={false}>
                  {draft.env.map((row, i) => (
                    <EnvRowView
                      key={row.key}
                      row={row}
                      index={i + 1}
                      uid={uid}
                      reduced={reduced}
                      errors={errors.env[row.key]}
                      showAll={submitted || touched.has(`env-${row.key}`)}
                      onTouch={() => touch(`env-${row.key}`)}
                      onChange={(patch) => updateRow(row.key, patch)}
                      onRename={(name) => renameRow(row.key, name)}
                      onRemove={() => removeRow(row.key)}
                    />
                  ))}
                </AnimatePresence>
              </ul>
            </div>
          )}
          {errors.envCount && (
            <p role="alert" className="m-0 mt-2 flex items-start gap-1.5 text-ui-sm text-danger">
              <ErrorIcon />
              <span>{errors.envCount}</span>
            </p>
          )}
          <div className="mt-2 flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              data-field="env-add"
              disabled={atMax}
              onClick={addRow}
              leadingIcon={<PlusIcon />}
            >
              Add variable
            </Button>
            {atMax && (
              <span className="text-ui-sm text-muted">That's the most an account can have.</span>
            )}
          </div>
        </fieldset>
      </div>

      <AnimatePresence initial={false}>
        {saveError && (
          <motion.p
            key="save-error"
            role="alert"
            data-testid="account-form-error"
            {...swap}
            className="m-0 mt-4 flex items-start gap-1.5 rounded-md border border-danger/40 bg-danger/5 px-3 py-2 text-ui-sm text-danger"
          >
            <ErrorIcon />
            <span>{saveError}</span>
          </motion.p>
        )}
      </AnimatePresence>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-line-soft border-t pt-3">
        <Button size="sm" variant="ghost" onClick={onCancel} data-testid="account-form-cancel">
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          loading={saving}
          loadingLabel="Saving…"
          disabled={needsFolder}
          title={needsFolder ? "Choose a folder first" : undefined}
          data-testid="account-form-save"
        >
          {mode === "edit" ? "Save changes" : "Add account"}
        </Button>
      </div>
    </form>
  );
}

/** A labelled form row: the label beside the control when there's room, above it when narrow. */
function Field({
  label,
  htmlFor,
  labelId,
  error,
  errorId,
  children,
}: {
  label: string;
  htmlFor?: string;
  labelId?: string;
  error: string | undefined;
  errorId: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-1.5 @lg:grid-cols-[8.5rem_minmax(0,1fr)] @lg:gap-x-4">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="pt-[7px] text-ui-sm font-medium text-text">
          {label}
        </label>
      ) : (
        <span id={labelId} className="pt-[7px] text-ui-sm font-medium text-text">
          {label}
        </span>
      )}
      <div className="min-w-0">
        {children}
        {error && (
          <p id={errorId} className="m-0 mt-1.5 flex items-start gap-1.5 text-ui-sm text-danger">
            <ErrorIcon />
            <span>{error}</span>
          </p>
        )}
      </div>
    </div>
  );
}

/** A segmented radio group (native radios, so arrow keys move between options and only select). */
function Segmented({
  name,
  labelledBy,
  value,
  options,
  onChange,
  invalid = false,
  describedBy,
}: {
  name: string;
  labelledBy: string;
  value: string;
  options: { value: string; label: string; testId?: string }[];
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      className={`inline-flex max-w-full flex-wrap gap-0.5 rounded-md border bg-board-well p-0.5 ${invalid ? "border-danger" : "border-line-soft"}`}
    >
      {options.map((o) => {
        const checked = o.value === value;
        return (
          <label
            key={o.value}
            data-testid={o.testId}
            className={`relative inline-flex h-7 cursor-pointer select-none items-center rounded-sm px-2.5 text-ui-sm font-medium transition-[background-color,color,box-shadow,transform] duration-120 ease-out-strong active:scale-[.97] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus has-[:focus-visible]:outline-offset-2 ${
              checked ? "bg-surface-raised text-text shadow-1" : "text-muted hover:text-text"
            }`}
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={checked}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.label}
          </label>
        );
      })}
    </div>
  );
}

function FolderHint({
  id,
  mode,
  folder,
  account,
  picking,
  onChoose,
}: {
  id: string;
  mode: FormMode;
  folder: FolderChoice;
  /** The account being edited or duplicated. */
  account: ClaudeAccount | undefined;
  picking: boolean;
  onChoose: () => void;
}) {
  const editing = mode === "edit" ? account : undefined;
  if (folder.kind === "existing") {
    const leavesAppFolder = editing?.managedConfigDir === true;
    return (
      <div id={id} className="mt-2 flex flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {folder.path ? (
            <span
              data-testid="account-form-folder-path"
              title={folder.path}
              className="min-w-0 flex-1 truncate rounded-md border border-line-soft bg-board px-2.5 py-1.5 text-ui-sm text-text [direction:rtl]"
            >
              <bdi>{folder.path}</bdi>
            </span>
          ) : (
            <span
              data-testid="account-form-folder-none"
              className="min-w-0 flex-1 truncate rounded-md border border-line-soft border-dashed px-2.5 py-1.5 text-ui-sm text-muted"
            >
              {picking ? "Choose a folder in the window that opened…" : "No folder chosen yet."}
            </span>
          )}
          <Button
            size="sm"
            variant={folder.path ? "ghost" : "secondary"}
            loading={picking}
            loadingLabel="Choosing…"
            data-testid="account-form-choose"
            onClick={onChoose}
          >
            {folder.path ? "Choose another…" : "Choose folder…"}
          </Button>
        </div>
        {leavesAppFolder && (
          <p className="m-0 text-ui-sm text-muted">
            The folder the app made for this account stays on disk.
          </p>
        )}
      </div>
    );
  }
  let text: string;
  if (folder.kind === "managed") {
    if (mode === "duplicate" && account && !account.managedConfigDir) {
      text = `The original uses ${account.configDir ?? "Claude's default folder"}; choose it again only if you want both to share one sign-in.`;
    } else if (editing?.managedConfigDir) {
      text = "The app's own folder for this account.";
    } else if (editing) {
      text =
        "The app makes a new folder for this account when you save. The current folder stays on disk.";
    } else {
      text =
        "The app makes a new folder for this account when you save. You sign in to it afterwards.";
    }
  } else {
    text =
      "Whatever Claude Code uses on its own (CLAUDE_CONFIG_DIR, or the .claude folder in your home).";
  }
  return (
    <p id={id} data-testid="account-form-folder-hint" className="m-0 mt-1.5 text-ui-sm text-muted">
      {text}
    </p>
  );
}

function EnvRowView({
  row,
  index,
  uid,
  reduced,
  errors,
  showAll,
  onTouch,
  onChange,
  onRename,
  onRemove,
}: {
  row: EnvRow;
  index: number;
  uid: string;
  reduced: boolean;
  errors: { name?: string; value?: string } | undefined;
  showAll: boolean;
  onTouch: () => void;
  onChange: (patch: Partial<EnvRow>) => void;
  /** A new name: a saved secret renamed away from its name must be typed again. */
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const base = `${uid}-env-${row.key}`;
  // A wrong name shows as soon as there is one (denied, listed twice, bad shape); "Enter a name." waits for a blur.
  const nameError = errors?.name && (showAll || row.name !== "") ? errors.name : undefined;
  // A renamed secret says at once that its value must be typed again.
  const valueError = showAll || isRenamedSecret(row) ? errors?.value : undefined;
  const typingSecret = row.sensitive && row.secret === "replace";

  function setSensitive(sensitive: boolean) {
    if (sensitive) {
      onChange({
        sensitive: true,
        secret: row.saved && row.value === "" ? "keep" : "replace",
      });
    } else {
      onChange({ sensitive: false, value: row.secret === "replace" ? row.value : "" });
    }
  }

  return (
    <motion.li
      aria-label={`Variable ${index}`}
      data-row={row.key}
      data-testid="env-row"
      initial={reduced ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: reduced ? 0 : 0.15, ease: EASE_OUT_STRONG } }}
      transition={{ duration: reduced ? 0 : 0.18, ease: EASE_OUT_STRONG }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onTouch();
      }}
      className="grid grid-cols-[minmax(0,1fr)_auto_1.75rem] items-start gap-x-2 gap-y-1.5 rounded-md border border-line-soft bg-board/50 p-2 @lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_auto_1.75rem] @lg:border-0 @lg:bg-transparent @lg:p-0"
    >
      <div className="min-w-0">
        <input
          type="text"
          value={row.name}
          autoComplete="off"
          spellCheck={false}
          placeholder="NAME"
          aria-label={`Variable ${index} name`}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? `${base}-name-error` : undefined}
          data-field="env-name"
          onChange={(e) => onRename(e.target.value)}
          className={`${FIELD} font-mono text-ui-sm ${fieldBorder(Boolean(nameError))}`}
        />
        {nameError && (
          <p
            id={`${base}-name-error`}
            className="m-0 mt-1 flex items-start gap-1.5 text-ui-sm text-danger"
          >
            <ErrorIcon />
            <span>{nameError}</span>
          </p>
        )}
      </div>

      <div className="order-last col-span-3 min-w-0 @lg:order-none @lg:col-span-1">
        {row.sensitive && row.saved && row.secret === "keep" ? (
          <div className="flex h-8 min-w-0 items-center gap-1">
            <span
              data-testid="env-secret-saved"
              className="mr-auto inline-flex min-w-0 items-center gap-1.5 truncate px-1 text-ui-sm text-muted"
            >
              <LockIcon />
              <span>
                <span aria-hidden>••• </span>saved
              </span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Replace the saved value of variable ${index}`}
              onClick={() => {
                onChange({ secret: "replace", value: "" });
                requestAnimationFrame(() => document.getElementById(`${base}-value`)?.focus());
              }}
            >
              Replace
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Clear the saved value of variable ${index}`}
              onClick={() => onChange({ secret: "clear" })}
              className="hover:bg-danger/10 hover:text-danger"
            >
              Clear
            </Button>
          </div>
        ) : row.sensitive && row.saved && row.secret === "clear" ? (
          <div className="flex h-8 min-w-0 items-center gap-1">
            <span
              data-testid="env-secret-cleared"
              className="mr-auto truncate px-1 text-ui-sm text-danger"
            >
              Cleared when you save
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Keep the saved value of variable ${index}`}
              onClick={() => onChange({ secret: "keep" })}
            >
              Undo
            </Button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-1">
            <input
              id={`${base}-value`}
              type={row.sensitive ? "password" : "text"}
              value={row.value}
              autoComplete={row.sensitive ? "new-password" : "off"}
              spellCheck={false}
              placeholder={typingSecret ? (row.saved ? "New secret" : "Secret") : "Value"}
              aria-label={`Variable ${index} ${row.sensitive ? "secret value" : "value"}`}
              aria-invalid={valueError ? true : undefined}
              aria-describedby={valueError ? `${base}-value-error` : undefined}
              data-field="env-value"
              onChange={(e) => onChange({ value: e.target.value })}
              className={`${FIELD} font-mono text-ui-sm ${fieldBorder(Boolean(valueError))}`}
            />
            {typingSecret && row.saved && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Keep the saved value of variable ${index}`}
                onClick={() => onChange({ secret: "keep", value: "" })}
              >
                Keep saved
              </Button>
            )}
          </div>
        )}
        {valueError && (
          <p
            id={`${base}-value-error`}
            className="m-0 mt-1 flex items-start gap-1.5 text-ui-sm text-danger"
          >
            <ErrorIcon />
            <span>{valueError}</span>
          </p>
        )}
        {!row.sensitive && row.saved && (
          <p className="m-0 mt-1 text-ui-sm text-muted">
            The saved secret is removed when you save.
          </p>
        )}
      </div>

      <div className="flex h-8 items-center">
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-ui-sm text-muted">
          <input
            type="checkbox"
            checked={row.sensitive}
            aria-label={`Variable ${index} is secret`}
            data-field="env-secret"
            onChange={(e) => setSensitive(e.target.checked)}
            className="size-3.5 accent-[var(--ce-accent-fill)]"
          />
          <span aria-hidden className="@lg:sr-only">
            Secret
          </span>
        </label>
      </div>

      <div className="flex h-8 items-center justify-center">
        <button
          type="button"
          aria-label={`Remove variable ${index}`}
          onClick={onRemove}
          className="inline-flex size-7 items-center justify-center rounded-sm text-muted transition-[background-color,color,transform] duration-120 ease-out-strong hover:bg-danger/10 hover:text-danger active:scale-[.97]"
        >
          <CrossIcon />
        </button>
      </div>
    </motion.li>
  );
}

function ErrorIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="mt-px size-3.5 shrink-0" fill="none">
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 4.6v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="11" r=".95" fill="currentColor" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none">
      <path
        d="m4.5 4.5 7 7m0-7-7 7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0" fill="none">
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.5 7V5.5a2.5 2.5 0 0 1 5 0V7" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
