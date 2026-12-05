import {LATEST_RELEASE_URL} from '../../../shared/release.ts';
import {StorageSettings} from '../components/StorageSettings.tsx';
import {useUnsavedChanges} from '../lib/unsaved.ts';
import { PROVIDERS, VENDORS } from "../../../shared/providers.ts";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { AuthState, AuthStatus, Settings, Vendor } from "../../../shared/types.ts";
import { api, errorText, post, download } from "../lib/api.ts";
import { formatDateTime, vendorName } from "../lib/format.ts";
import { readAnswerFont, setAnswerFont, type AnswerFont } from "../lib/storage.ts";
import { useApp } from "../context.ts";
import { ViewHeader } from "../components/ViewHeader.tsx";
import { InlineError, Tag, VendorBadge } from "../components/common.tsx";
import { IconAlert, IconCheck } from "../components/icons.tsx";
import {ProviderToggle} from '../components/ProviderToggle.tsx';
import {settingsFormPayload} from '../lib/settings-form.ts';

/** Text the user is editing for list-like fields; turned back into arrays on save. */
type ListDrafts = { roots: string };

function listDrafts(settings: Settings): ListDrafts {
  return {
    roots: settings.kit.allowedRoots.join("\n"),
  };
}

const splitLines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

function compose(draft: Settings, lists: ListDrafts): Settings {
  return {
    ...draft,
    kit: { ...draft.kit, allowedRoots: splitLines(lists.roots) },
  };
}

export function SettingsView() {
  const { state, reloadState } = useApp();
  const saved = state?.settings ?? null;
  const [draft, setDraft] = useState<Settings | null>(saved);
  const [lists, setLists] = useState<ListDrafts | null>(saved ? listDrafts(saved) : null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = !!draft && !!lists && !!saved && JSON.stringify(settingsFormPayload(compose(draft, lists))) !== JSON.stringify(settingsFormPayload(saved));

  useUnsavedChanges(dirty);
  // Adopt server-side changes while the form has no unsaved edits.
  useEffect(() => {
    if (saved && !dirty) {
      setDraft(saved);
      setLists(listDrafts(saved));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);

  const update = (fn: (s: Settings) => Settings) => {
    setDraft((current) => (current ? fn(current) : current));
    setSavedAt(null);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft || !lists) return;
    setSaving(true);
    setSaveError(null);
    try {
      const body=settingsFormPayload(compose(draft,lists));
      const next = await api<Settings>("/api/settings", { method: "PUT", body });
      setDraft(next);
      setLists(listDrafts(next));
      setSavedAt(new Date().toISOString());
      await reloadState();
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    if (!saved) return;
    setDraft(saved);
    setLists(listDrafts(saved));
    setSaveError(null);
  };

  return (
    <div className="view">
      <ViewHeader title="設定" />
      <div className="page">
        <div className="page-inner stack-lg">
          {!draft || !lists ? (
            <p className="loading-text">読み込み中…</p>
          ) : (
            <form onSubmit={save} className="stack-lg settings-form" noValidate>
              <Section title="テーマ" description="変更したら、下の「保存」を押すと反映されます。"><SelectField label="表示テーマ" value={draft.ui.theme} options={[["light", "ライト"], ["dark", "ダーク"]]} onChange={(theme) => update((s) => ({ ...s, ui: { theme: theme as "dark" | "light" } }))} /></Section>
              <Section title="AIの呼び出し" description="接続先・モデル・APIキーは「AI接続」で設定します。変更したら、下の「保存」を押すと反映されます。">
                <div className="grid-2">
                  <NumberField
                    label="1回のAI呼び出しの期限（秒）"
                    hint="AIの答えをこの秒数まで待ちます。超えると、その回は止まります（自動では再試行しません）。長い答えや推論を強くしたときは長めにします。通常は変えなくてかまいません。"
                    min={30}
                    max={7200}
                    value={draft.cli.timeoutSec}
                    onChange={(value) => update((s) => ({ ...s, cli: { ...s.cli, timeoutSec: value } }))}
                  />
                </div>
              </Section>

              <Section title="Web検索（有料）" description="Web検索は有料です。検索1回につき約 $0.01 と、検索結果を読む分のトークン代が、接続先（Anthropic・OpenAI）のアカウントに請求されます。検索の言葉は接続先の検索に送られます。出典は必ず表示します。">
                <div className="stack">
                  <label><input type="checkbox" checked={draft.webSearch.enabled} onChange={e=>update(s=>({...s,webSearch:{...s.webSearch,enabled:e.target.checked}}))}/> Web検索を使えるようにする</label>
                  <p className="muted-small">設定を保存したあと、入力欄の「Web検索」をONにしたときだけ使います。アプリを起動したときはOFFです。</p>
                  <fieldset><legend>検索する回</legend>{([['round0','第0回'],['round1','第1回'],['round2','第2回（深くだけ）'],['single','1対1']] as const).map(([key,label])=><label key={key} className="web-round-choice"><input type="checkbox" checked={draft.webSearch.rounds[key]} onChange={e=>update(s=>({...s,webSearch:{...s.webSearch,rounds:{...s.webSearch.rounds,[key]:e.target.checked}}}))}/> {label}</label>)}</fieldset>
                  <NumberField label="1回の呼び出しでの最大検索回数" min={1} max={10} value={draft.webSearch.maxUses} onChange={maxUses=>update(s=>({...s,webSearch:{...s.webSearch,maxUses}}))}/>
                  <label><input type="checkbox" checked={draft.webSearch.sourcesOpen} onChange={e=>update(s=>({...s,webSearch:{...s.webSearch,sourcesOpen:e.target.checked}}))}/> 出典を初めから開く</label>
                  <p className="muted-small">OFFなら出典の詳細を初めは閉じます。引用リンクと「出典」の見出しは必ず表示します。</p>
                </div>
              </Section>

              <Section title="話し合い" description="AIに渡す会話の文脈の量です。全角・半角とも1文字として数えます。変更したら、下の「保存」を押すと反映されます。">
                <div className="stack">
                  <div className="usage-table-wrap"><table><thead><tr><th>選ぶもの</th><th>AIに聞く回数</th><th>返ってくるもの</th><th>目安の時間</th></tr></thead><tbody><tr><td>標準</td><td>4回</td><td>最終結論と、ほかの候補（議論の内容と会話の内容詳細は開いて読めます）</td><td>約51〜56秒</td></tr><tr><td>深く</td><td>6回</td><td>標準に加え、直した答えと最終のおすすめ（両方が選んだ候補を最終結論にします）</td><td>約68秒</td></tr><tr><td>交互レビュー（往復の上限 n）</td><td>最大2＋2n回</td><td>主導のAIが書き、指摘を受けて直した最終案</td><td>上限3の実測：約204秒</td></tr><tr><td>指示書</td><td>2回</td><td>実装AI向け指示書（Markdown）</td><td>約67秒</td></tr></tbody></table><p className="muted-small">2026-11-01の4.0.5画面試験の実測（Haiku 5.5 / GPT-6 Luna、操作・画面反映待ちを含む）。依頼の長さやモデルで変わります。交互レビューは早く終わる場合があります。</p></div>
                  <NumberField
                    label="会話の文脈の上限（文字）"
                    min={0}
                    max={200000}
                    value={draft.council.historyChars}
                    onChange={(value) => update((s) => ({ ...s, council: { ...s.council, historyChars: value } }))}
                  />
                </div>
              </Section>

              <Section title="書き出し" description="Markdown・ZIP の書き出しの設定です。全角・半角とも1文字として数えます。変更したら、下の「保存」を押すと反映されます。">
                <div className="grid-3">
                  <NumberField
                    label="会話ログ（全文）を分ける大きさ（文字）"
                    min={20000}
                    max={2000000}
                    value={draft.export.logSplitChars}
                    onChange={(value) => update((s) => ({ ...s, export: { ...s.export, logSplitChars: value } }))}
                  />
                </div>
              </Section>

              <Section title="アプリ">
                <StorageSettings />
                <AppInfo />
                {LATEST_RELEASE_URL&&<a href={LATEST_RELEASE_URL} target="_blank" rel="noreferrer">最新版の入手先</a>}
                <button className="btn" type="button" onClick={()=>void download('/api/diagnostics','Heroes-diagnostics.zip').catch(e=>setSaveError(errorText(e)))}>診断を書き出す</button><p className="muted-small">版・OS・キーを除く設定・直近のエラーの種類と時刻をZIPにします。会話本文とキーのファイルの場所は含めません。</p>
              </Section>

              <div className={dirty || saveError ? "save-bar is-sticky" : "save-bar"} role="region" aria-label="保存">
                <div className="save-status" aria-live="polite">
                  {saveError ? (
                    <span className="error-text">
                      <IconAlert size={14} strokeWidth={2} />
                      {saveError}
                    </span>
                  ) : savedAt && !dirty ? (
                    <span className="ok-text">
                      <IconCheck size={14} />
                      保存しました
                    </span>
                  ) : dirty ? (
                    <span className="muted-small">保存していない変更があります</span>
                  ) : (
                    <span className="muted-small">変更はありません</span>
                  )}
                </div>
                <button type="button" className="btn btn-quiet" disabled={!dirty || saving} onClick={reset}>
                  元に戻す
                </button>
                <button type="submit" className="btn btn-primary" disabled={!dirty || saving}>
                  {saving ? "保存しています…" : "保存"}
                </button>
              </div>
            </form>
          )}
          <ReviewPresetsPanel />
          <DisplaySection />
        </div>
      </div>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-head">
        <h2 id={id} className="panel-title">
          {title}
        </h2>
      </div>
      {description && <p className="muted-text panel-desc">{description}</p>}
      <div className="stack">{children}</div>
    </section>
  );
}

function TextField(props: { label: string; value: string; onChange: (value: string) => void; hint?: string; mono?: boolean; type?: "text" }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {props.label}
      </label>
      <input
        id={id}
        className={props.mono ? "input mono" : "input"}
        type={props.type ?? "text"}
        value={props.value}
        spellCheck={false}
        autoComplete="off"
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint && (
        <span className="field-hint" id={`${id}-hint`}>
          {props.hint}
        </span>
      )}
    </div>
  );
}

function TextAreaField(props: { label: string; value: string; onChange: (value: string) => void; hint?: string }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {props.label}
      </label>
      <textarea
        id={id}
        className="input mono textarea"
        rows={3}
        value={props.value}
        spellCheck={false}
        aria-describedby={props.hint ? `${id}-hint` : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint && (
        <span className="field-hint" id={`${id}-hint`}>
          {props.hint}
        </span>
      )}
    </div>
  );
}

/** Integer input; an empty or invalid entry is kept as NaN so the server's range message is shown on save. */
function NumberField(props: { label: string; value: number; onChange: (value: number) => void; min: number; max: number; hint?: string }) {
  const id = useId();
  const [text, setText] = useState(Number.isFinite(props.value) ? String(props.value) : "");
  useEffect(() => {
    if (Number(text) !== props.value) setText(Number.isFinite(props.value) ? String(props.value) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.value]);
  const invalid = text.trim() === "" || !Number.isInteger(Number(text)) || Number(text) < props.min || Number(text) > props.max;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {props.label}
      </label>
      <input
        id={id}
        className="input input-number"
        inputMode="numeric"
        value={text}
        aria-invalid={invalid}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          const value = event.target.value.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
          setText(value);
          props.onChange(value.trim() === "" ? Number.NaN : Number(value));
        }}
      />
      <span className={invalid ? "field-hint is-error" : "field-hint"} id={`${id}-hint`}>
        {props.hint ? `${props.hint}（${props.min}〜${props.max}）` : `${props.min}〜${props.max}`}
      </span>
    </div>
  );
}

function SelectField(props: { label: string; value: string; options: Array<[string, string]>; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {props.label}
      </label>
      <select id={id} className="input" value={props.value} onChange={(event) => props.onChange(event.target.value)}>
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

function CheckField(props: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={props.checked} onChange={(event) => props.onChange(event.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

function AppInfo() {
  const { state } = useApp();
  if (!state) return null;
  return (
    <dl className="kv kv-compact">
      <dt>版</dt>
      <dd className="mono">{state.version}</dd>
      <dt>データフォルダー</dt>
      <dd className="mono">{state.dataDir}</dd>
      <dt>OS</dt>
      <dd className="mono">{state.platform}</dd>
    </dl>
  );
}

function DisplaySection() {
  const [font, setFont] = useState<AnswerFont>(readAnswerFont);
  const choose = (value: AnswerFont) => {
    setFont(value);
    setAnswerFont(value);
  };
  return (
    <section className="panel" aria-labelledby="display-title">
      <div className="panel-head">
        <h2 id="display-title" className="panel-title">
          表示
        </h2>
        <Tag tone="outline">このPCのアプリ</Tag>
      </div>
      <p className="muted-text panel-desc">AIの回答の書体です。すぐに反映され、保存ボタンは不要です。</p>
      <div className="segmented" role="group" aria-label="回答の書体">
        <button type="button" className="seg" aria-pressed={font === "serif"} onClick={() => choose("serif")}>
          <span className="font-sample-serif">明朝体</span>
        </button>
        <button type="button" className="seg" aria-pressed={font === "sans"} onClick={() => choose("sans")}>
          ゴシック体
        </button>
      </div>
    </section>
  );
}

/**
 * 主導の交互レビューの往復の上限（SPEC v3.1 B3・D31-06）。担当は主導ともう一方のAI、モデルと推論はAIの設定のもの。
 * 往復は既定のプリセットの値を使う（プリセットの担当・モデルの欄は 3.1.0 では使わないので、ここでは出さない）。
 */
function ReviewPresetsPanel() {
  const { state, reloadState } = useApp();
  const saved = state?.settings.reviewLoop ?? null;
  const preset = saved ? (saved.presets.find((p) => p.id === saved.defaultPresetId) ?? saved.presets[0]) : undefined;
  const [cycles, setCycles] = useState<1 | 2 | 3 | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!saved || !preset) return null;
  const value = cycles ?? preset.maxCycles;
  const dirty = value !== preset.maxCycles;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const presets = saved.presets.map((p) => (p.id === preset.id ? { ...p, maxCycles: value } : p));
      await api<Settings>("/api/settings", { method: "PUT", body: { reviewLoop: { presets, defaultPresetId: preset.id } } });
      await reloadState();
      setCycles(null);
      setSavedAt(new Date().toISOString());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel review-presets" aria-labelledby="review-presets-title">
      <div className="panel-head">
        <h2 id="review-presets-title" className="panel-title">交互レビュー（主導を選んだあと）</h2>
      </div>
      <p className="muted-text panel-desc">主導が書き、もう一方が指摘し、主導が直します。担当は1回目の結果で選んだ主導ともう一方のAI、モデルと推論は「AI接続」の設定のものです。ここで決めるのは往復の上限だけです。変更したら、下の「保存」を押すと反映されます。</p>
      <div className="review-row">
        <label className="composer-select"><span>往復の上限</span><select className="input" aria-label="交互レビューの往復の上限" value={value} disabled={busy} onChange={(e) => { setCycles(Number(e.target.value) as 1 | 2 | 3); setSavedAt(null); }}>
          {[1, 2, 3].map((n) => <option key={n} value={n}>{n}往復</option>)}
        </select></label>
        <span className="muted-small">AIを最大{2 + 2 * value}回呼びます。</span>
      </div>
      <div className="save-bar">
        <div className="save-status" aria-live="polite">
          {error ? <span className="error-text"><IconAlert size={14} strokeWidth={2} />{error}</span> : savedAt && !dirty ? <span className="ok-text"><IconCheck size={14} />保存しました</span> : dirty ? <span className="muted-small">保存していない変更があります</span> : null}
        </div>
        <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => void save()}>{busy ? "保存しています…" : "保存"}</button>
      </div>
    </section>
  );
}
