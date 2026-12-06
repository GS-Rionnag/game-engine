import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentType, type CSSProperties, useState } from "react";
import { expect } from "storybook/test";
import {
  BOT,
  BOT_STATES,
  BOT_TYPES,
  type BotState,
  type BotTypeId,
  type BotViewProps,
  VARIANT_NAMES,
} from "./catalogue";
import { StyleA as PaperBot } from "./StyleA";
import { StyleB as InkBot } from "./StyleB";
import { StyleC as ToyBot } from "./StyleC";

/** Bot crew style exploration (Burrow spec §3, §6). Three directions; the owner picks one, D2 rebuilds it. */
const meta = {
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

type Bot = ComponentType<BotViewProps>;
interface StyleEntry {
  id: string;
  label: string;
  idea: string;
  Bot: Bot;
}
const STYLES: [StyleEntry, StyleEntry, StyleEntry] = [
  {
    id: "a",
    label: "A · Paper cut-outs",
    idea: "Layered card, deckled edges, brad-pinned arms, red stitches. Stiff, puppet-like motion.",
    Bot: PaperBot,
  },
  {
    id: "b",
    label: "B · Ink & wash",
    idea: "Hand-inked wobbly line, pencil hatching, watercolour that bleeds past the line. Lines boil while working.",
    Bot: InkBot,
  },
  {
    id: "c",
    label: "C · Soft toys",
    idea: "Moulded vinyl and felt: glossy highlight, big glinting eyes, stitched seams. Squishy springs.",
    Bot: ToyBot,
  },
];

const page: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: 16,
  padding: 16,
  background: "var(--ce-canvas)",
};
const panel: CSSProperties = {
  background: "var(--ce-canvas)",
  color: "var(--ce-text)",
  borderRadius: 12,
  padding: "14px 18px 18px",
  border: "1px solid var(--ce-line-soft)",
};
const CELL_W = 150;
const ROW_H = 172;

function Cell({
  Bot,
  type,
  variant,
  state,
  name,
  replay,
}: {
  Bot: Bot;
  type: BotTypeId;
  variant?: number;
  state: BotState;
  name: string;
  replay: number;
}) {
  return (
    <div
      style={{
        width: CELL_W,
        height: ROW_H,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        paddingBottom: 24,
      }}
    >
      <Bot key={replay} type={type} variant={variant} state={state} name={name} />
    </div>
  );
}

function Sheet({ Bot, theme }: { Bot: Bot; theme: "light" | "dark" }) {
  const [replay, setReplay] = useState({ hatch: 0, retire: 0 });
  const grid: CSSProperties = {
    display: "grid",
    gridTemplateColumns: `108px repeat(${BOT_STATES.length}, ${CELL_W}px)`,
    alignItems: "center",
  };
  return (
    <section data-theme={theme} aria-label={`${theme} sheet`} data-sheet={theme} style={panel}>
      <h3
        style={{
          margin: "0 0 6px",
          font: "600 13.5px/1.3 var(--font-ui)",
          color: "var(--ce-text-muted)",
        }}
      >
        {theme === "light" ? "Porcelain (light)" : "Night glaze (dark)"}
      </h3>
      <div style={grid}>
        <span />
        {BOT_STATES.map((s) => (
          <span
            key={s.id}
            style={{
              display: "flex",
              gap: 6,
              alignItems: "center",
              justifyContent: "center",
              font: "600 12.5px/1.25 var(--font-ui)",
            }}
          >
            {s.label}
            {(s.id === "hatch" || s.id === "retire") && (
              <button
                type="button"
                aria-label={`Replay ${s.label.toLowerCase()} (${theme})`}
                onClick={() => setReplay((r) => ({ ...r, [s.id]: r[s.id as "hatch"] + 1 }))}
                style={{
                  font: "500 11px/1 var(--font-ui)",
                  padding: "4px 7px",
                  borderRadius: 6,
                  border: "1px solid var(--ce-line)",
                  background: "var(--ce-surface-raised)",
                  color: "var(--ce-text)",
                  cursor: "pointer",
                }}
              >
                Replay
              </button>
            )}
          </span>
        ))}
      </div>
      {BOT_TYPES.map((t) => (
        <div key={t.id} style={grid}>
          <RowLabel title={t.role} note={t.look} />
          {BOT_STATES.map((s) => (
            <Cell
              key={s.id}
              Bot={Bot}
              type={t.id}
              state={s.id}
              name={t.name}
              replay={s.id === "hatch" || s.id === "retire" ? replay[s.id] : 0}
            />
          ))}
        </div>
      ))}
      <div style={{ ...grid, borderTop: "1px dashed var(--ce-line)", marginTop: 6 }}>
        <RowLabel
          title="Same-type copies"
          note="hue shift, accessory, pattern; critics carry a persona badge"
        />
        {(["scribe", "critic"] as const).flatMap((type) =>
          [0, 1, 2].map((i) => (
            <Cell
              key={`${type}${i}`}
              Bot={Bot}
              type={type}
              variant={i}
              state={i === 1 ? "hover" : "idle"}
              name={VARIANT_NAMES[type]?.[i] ?? BOT[type].name}
              replay={0}
            />
          )),
        )}
      </div>
    </section>
  );
}

function RowLabel({ title, note }: { title: string; note: string }) {
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 2, paddingRight: 8 }}>
      <span style={{ font: "600 13.5px/1.3 var(--font-ui)" }}>{title}</span>
      <span style={{ font: "400 11px/1.3 var(--font-ui)", color: "var(--ce-text-muted)" }}>
        {note}
      </span>
    </span>
  );
}

function FullSheet({ index }: { index: number }) {
  const s = STYLES[index] ?? STYLES[0];
  return (
    <div>
      <header style={{ padding: "16px 16px 0", color: "var(--ce-text)" }}>
        <h2 style={{ margin: 0, font: "500 19px/1.2 var(--font-text)" }}>{s.label}</h2>
        <p
          style={{
            margin: "4px 0 0",
            font: "400 13.5px/1.4 var(--font-ui)",
            color: "var(--ce-text-muted)",
          }}
        >
          {s.idea}
        </p>
      </header>
      <div style={page}>
        <Sheet Bot={s.Bot} theme="light" />
        <Sheet Bot={s.Bot} theme="dark" />
      </div>
    </div>
  );
}

const sheetPlay: Story["play"] = async ({ canvas }) => {
  await expect(canvas.getAllByRole("img", { name: /\(Director\), idle/ })).toHaveLength(2);
  await expect(canvas.getAllByRole("img", { name: /\(Critic\)/ }).length).toBeGreaterThan(20);
  await expect(canvas.getAllByRole("button", { name: /Replay/ })).toHaveLength(4);
};
export const StyleA: Story = { render: () => <FullSheet index={0} />, play: sheetPlay };
export const StyleB: Story = { render: () => <FullSheet index={1} />, play: sheetPlay };
export const StyleC: Story = { render: () => <FullSheet index={2} />, play: sheetPlay };

const COMPARE: BotTypeId[] = ["director", "scribe", "tinker", "inspector"];
/** The Director + three types, idle and working, in all three styles, light and dark. */
export const Compare: Story = {
  render: () => (
    <div style={page}>
      {(["light", "dark"] as const).map((theme) => (
        <section key={theme} data-theme={theme} aria-label={`${theme} comparison`} style={panel}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `84px repeat(6, ${CELL_W}px)`,
              alignItems: "center",
            }}
          >
            <span />
            {STYLES.flatMap((s) =>
              ["idle", "working"].map((st) => (
                <span
                  key={s.id + st}
                  style={{
                    textAlign: "center",
                    font: "600 12.5px/1.3 var(--font-ui)",
                    paddingBottom: 44,
                  }}
                >
                  {s.label.split(" · ")[1]}
                  <span
                    style={{ display: "block", fontWeight: 400, color: "var(--ce-text-muted)" }}
                  >
                    {st}
                  </span>
                </span>
              )),
            )}
            {COMPARE.map((type) => (
              <Row key={type} type={type} />
            ))}
          </div>
        </section>
      ))}
    </div>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("img", { name: /\(Director\), working/ })).toHaveLength(6);
  },
};
function Row({ type }: { type: BotTypeId }) {
  return (
    <>
      <RowLabel title={BOT[type].role} note="" />
      {STYLES.flatMap((s) =>
        (["idle", "working"] as const).map((st) => (
          <Cell
            key={s.id + st}
            Bot={s.Bot}
            type={type}
            state={st}
            name={BOT[type].name}
            replay={0}
          />
        )),
      )}
    </>
  );
}

/** Real hover, press and keyboard focus. Eyes follow the pointer. */
function Playground() {
  const [style, setStyle] = useState(0);
  const current = STYLES[style] ?? STYLES[0];
  const Bot = current.Bot;
  return (
    <div
      style={{
        padding: 24,
        minHeight: "100vh",
        background: "var(--ce-canvas)",
        color: "var(--ce-text)",
      }}
    >
      <div
        role="radiogroup"
        aria-label="Style"
        style={{
          display: "inline-flex",
          gap: 4,
          padding: 3,
          borderRadius: 9,
          background: "var(--ce-surface)",
          border: "1px solid var(--ce-line-soft)",
        }}
      >
        {STYLES.map((s, i) => (
          // biome-ignore lint/a11y/useSemanticElements: a segmented control, styled as one
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={style === i}
            onClick={() => setStyle(i)}
            style={{
              font: "500 13.5px/1.3 var(--font-ui)",
              padding: "6px 12px",
              borderRadius: 6,
              border: 0,
              cursor: "pointer",
              background: style === i ? "var(--ce-surface-raised)" : "transparent",
              boxShadow: style === i ? "var(--ce-shadow-1)" : "none",
              color: style === i ? "var(--ce-text)" : "var(--ce-text-muted)",
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      <p
        style={{
          font: "400 13.5px/1.4 var(--font-ui)",
          color: "var(--ce-text-muted)",
          margin: "10px 0 0",
        }}
      >
        {current.idea}
      </p>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 28,
          marginTop: 40,
          alignItems: "flex-end",
        }}
      >
        {BOT_TYPES.map((t) => (
          <Pressable key={t.id} Bot={Bot} type={t.id} />
        ))}
      </div>
    </div>
  );
}
function Pressable({ Bot, type }: { Bot: Bot; type: BotTypeId }) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [press, setPress] = useState(false);
  const state: BotState = press ? "press" : hover || focus ? "hover" : "idle";
  return (
    <button
      type="button"
      aria-label={`${BOT[type].name}, open peek panel`}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => {
        setHover(false);
        setPress(false);
      }}
      onPointerDown={() => setPress(true)}
      onPointerUp={() => setPress(false)}
      onFocus={(e) => setFocus(e.currentTarget.matches(":focus-visible"))}
      onBlur={() => setFocus(false)}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && setPress(true)}
      onKeyUp={() => setPress(false)}
      style={{
        padding: "8px 8px 28px",
        border: 0,
        borderRadius: 12,
        background: "transparent",
        cursor: "pointer",
      }}
    >
      <Bot type={type} state={state} name={BOT[type].name} lookAt />
    </button>
  );
}
export const Interactive: Story = {
  render: () => <Playground />,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("radio", { name: /Soft toys/ }));
    await expect(canvas.getByRole("radio", { name: /Soft toys/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const scribe = canvas.getByRole("button", { name: /Wren Quillby/ });
    await userEvent.hover(scribe);
    await expect(canvas.getByRole("img", { name: /Wren Quillby.*hover/ })).toBeVisible();
    await userEvent.unhover(scribe);
    await userEvent.click(canvas.getByRole("radio", { name: /Paper/ }));
  },
};
