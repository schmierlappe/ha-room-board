import { Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Icon, useEntities, useService, type EntityView } from "@glasshome/widget-sdk";
import { Half } from "./half";
import { Keyed } from "./keyed";
import { lite } from "../lite";
import { openable } from "./util";

/**
 * Shopping and to-do lists — Bring!, Home Assistant's own list, anything that
 * is a `todo` entity. The entity's state is how many items are still open;
 * the items themselves are asked for (todo.get_items) for the one list that
 * is showing. Ticking and adding go through the same integration, so Bring's
 * app and the board are the one list.
 */

export type TodoItem = { uid: string; summary: string; description?: string; due?: string };

/** How many items are still open, from the entity's own state. */
export const openCount = (entity: EntityView | undefined) => {
  const value = Number(entity?.state);
  return Number.isFinite(value) ? value : 0;
};

/* A list whose integration has lost it (a Bring! list deleted in the app)
   stays behind as unavailable, and asking it for items fails — Home
   Assistant answers that the call matched no entity. Left off instead. */
const usable = (entity: EntityView | undefined) =>
  !!entity && entity.state !== "unavailable" && entity.state !== "unknown";

/* Home Assistant's TodoListEntityFeature. A list that says nothing of what
   it can do is taken to do it all. */
const CREATE = 1;
const UPDATE = 4;
const can = (entity: EntityView | undefined, feature: number) => {
  const features = entity?.attributes?.supported_features;
  return typeof features !== "number" || (features & feature) !== 0;
};

const GREEN = "#22c55e";

const listIcon = (entity: EntityView) => {
  const own = entity.attributes?.icon;
  if (typeof own === "string" && own) return own;
  return /shop|einkauf|bring|grocer|supermarkt/i.test(`${entity.id} ${entity.friendlyName ?? ""}`)
    ? "mdi:cart-outline"
    : "mdi:format-list-checks";
};

/**
 * The lists' names without what they share. An integration puts its account
 * before each ("Household of Ann Groceries", "Household of Ann Hardware
 * store"), and cut to a chip they would all read alike. Lists that begin with
 * the same two words lose every word they have in common, and always keep one.
 */
export function shortNames(lists: { id: string; friendlyName?: string | null }[]): Map<string, string> {
  const words = lists.map((list) => ({ id: list.id, words: (list.friendlyName ?? list.id).trim().split(/\s+/) }));
  const groups = new Map<string, typeof words>();
  for (const list of words) {
    const key = list.words.slice(0, 2).join(" ").toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), list]);
  }
  const out = new Map<string, string>();
  for (const group of groups.values()) {
    let shared = 0;
    if (group.length > 1) {
      const most = Math.min(...group.map((list) => list.words.length)) - 1;
      while (shared < most && group.every((list) => list.words[shared] === group[0]!.words[shared])) shared++;
      if (shared < 2) shared = 0;
    }
    for (const list of group) {
      const name = list.words.slice(shared).join(" ").replace(/^[\s\-–:·|]+/, "");
      out.set(list.id, name || list.words.join(" "));
    }
  }
  return out;
}

/** Today, Tomorrow, or the day; and whether it has passed. */
function dueOf(due: string): { text: string; late: boolean } {
  /* A bare date is that day here, not midnight UTC. */
  const date = new Date(due.length === 10 ? `${due}T00:00:00` : due);
  if (Number.isNaN(date.getTime())) return { text: due, late: false };
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(date) - midnight(new Date())) / 86_400_000);
  const day =
    days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return { text: day, late: due.length === 10 ? days < 0 : date.getTime() < Date.now() };
}

/** The lists that are there, with their short names, and the one chosen. */
const CHOSEN = "room-board-todo-list";
const [chosen, setChosen] = createSignal(read());
function read(): string {
  try {
    return localStorage.getItem(CHOSEN) ?? "";
  } catch {
    return "";
  }
}
const choose = (id: string) => {
  setChosen(id);
  try {
    localStorage.setItem(CHOSEN, id);
  } catch {
    /* No storage: kept until the page is loaded again. */
  }
};

/* Named among all the house's lists, switched off ones too: with a single
   one of an account left on, it would have nothing to share its name with. */
function useLists(ids: () => string[], house: () => EntityView[]) {
  const all = useEntities(ids);
  const lists = createMemo(() => all().filter(usable));
  const names = createMemo(() => shortNames(house()));
  const name = (list: EntityView) => names().get(list.id) ?? list.friendlyName ?? list.id;
  return { lists, name };
}

/** One list's items, read again whenever it changes, and what can be done to them. */
function useList(entity: () => EntityView | undefined) {
  const { callService } = useService();
  const [items, setItems] = createSignal<TodoItem[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  /* Ticked here, waiting for the list to say so: drawn struck through at once. */
  const [ticked, setTicked] = createSignal<string[]>([]);
  /* The last one ticked, for as long as it can be taken back. */
  const [last, setLast] = createSignal<{ list: string; item: TodoItem } | undefined>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  let asked = 0;

  const load = async () => {
    const list = entity();
    if (!list) return;
    const turn = ++asked;
    let next: TodoItem[] = [];
    try {
      const response = (await callService(
        "todo",
        "get_items",
        { status: ["needs_action"] },
        { entity_id: list.id },
        { returnResponse: true },
      )) as Record<string, any> | undefined;
      const own = response?.[list.id] ?? response?.response?.[list.id];
      const rows: any[] = Array.isArray(own?.items) ? own.items : [];
      next = rows.map((item) => ({
        uid: String(item.uid ?? item.summary),
        summary: String(item.summary ?? ""),
        description: item.description ? String(item.description) : undefined,
        due: item.due ? String(item.due) : undefined,
      }));
    } catch {
      /* Shown as it was: one answer that failed does not empty the list. */
      if (turn === asked) next = items();
    }
    /* Another list was chosen, or asked again, while this one answered. */
    if (turn !== asked) return;
    setItems(next);
    setTicked([]);
    setLoaded(true);
  };

  /* Read again whenever the list changes — from here, from Bring's app, from
     anyone: its state (the open count) and its last change say so. */
  const version = createMemo(() => {
    const list = entity();
    return list ? `${list.id}|${list.state}|${list.lastUpdated?.getTime?.() ?? ""}` : "";
  });
  createEffect(
    on(version, (now, before) => {
      if (before !== undefined && before.split("|")[0] !== now.split("|")[0]) {
        setItems([]);
        setTicked([]);
        setLoaded(false);
      }
      void load();
    }),
  );

  const mark = (list: string, item: TodoItem, status: "completed" | "needs_action") =>
    callService("todo", "update_item", { item: item.uid, status }, { entity_id: list });

  const tick = (item: TodoItem) => {
    const list = entity();
    if (!list || ticked().includes(item.uid)) return;
    setTicked((was) => [...was, item.uid]);
    setLast({ list: list.id, item });
    clearTimeout(timer);
    timer = setTimeout(() => setLast(undefined), 8000);
    void mark(list.id, item, "completed").catch(() => {
      setTicked((was) => was.filter((id) => id !== item.uid));
      setLast(undefined);
    });
  };

  const undo = () => {
    const was = last();
    if (!was) return;
    setLast(undefined);
    setTicked((ids) => ids.filter((id) => id !== was.item.uid));
    void mark(was.list, was.item, "needs_action")
      .catch(() => undefined)
      .then(() => load());
  };

  /* Read back either way: Bring's integration can report a failure after it
     has saved the item (an error in reading Bring's reply), and the list then
     has it all the same. Only one that truly did not arrive is said so. */
  const add = async (text: string): Promise<boolean> => {
    const list = entity();
    if (!list) return false;
    await callService("todo", "add_item", { item: text }, { entity_id: list.id }).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 800));
    await load();
    return entity()?.id !== list.id || items().some((item) => item.summary.toLowerCase() === text.toLowerCase());
  };

  return { items, loaded, ticked, last, tick, undo, add };
}

const swallow = (event: Event) => event.stopPropagation();

/** The lists as chips, each with what is open on it. */
function Chips(props: { lists: EntityView[]; name: (list: EntityView) => string; active?: string; onPick: (id: string) => void }) {
  let row: HTMLDivElement | undefined;
  /* The chosen one in view, where the row is wider than its tile. Only the
     row is moved: scrollIntoView would move the board with it. */
  createEffect(
    on([() => props.active, () => props.lists.length], () => {
      queueMicrotask(() => {
        const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!row || !tab || row.scrollWidth <= row.clientWidth) return;
        const at = tab.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
        row.scrollTo({ left: at - (row.clientWidth - tab.offsetWidth) / 2, behavior: lite() ? "auto" : "smooth" });
      });
    }),
  );
  return (
    <div ref={row} class="rb-todo-tabs" role="tablist" aria-label="Lists">
      <Keyed each={props.lists} by={(list) => list.id}>
        {(list) => (
          <button
            type="button"
            role="tab"
            class="rb-todo-tab"
            aria-selected={list.id === props.active}
            data-empty={openCount(list) === 0}
            title={list.friendlyName ?? list.id}
            onClick={(event) => {
              event.stopPropagation();
              props.onPick(list.id);
            }}
          >
            <Icon icon={listIcon(list)} width="15" />
            <span class="rb-truncate">{props.name(list)}</span>
            <b>{openCount(list)}</b>
          </button>
        )}
      </Keyed>
    </div>
  );
}

/**
 * The card: one list, its open items, and a circle to tick each off. The
 * lists with something on them are chips along the top where the tile has the
 * height; the rest are in the overlay. What does not fit is left out a whole
 * row at a time, and the count in the head says how many there are.
 */
export function TodoCard(props: { ids: string[]; house: EntityView[]; onOpen: (adding?: boolean) => void }) {
  const { lists, name } = useLists(() => props.ids, () => props.house);
  const busy = createMemo(() => lists().filter((list) => openCount(list) > 0));
  const total = () => busy().reduce((sum, list) => sum + openCount(list), 0);
  /* The one chosen, while there is something on it; else the first that has. */
  const active = createMemo(() => busy().find((list) => list.id === chosen()) ?? busy()[0]);
  const list = useList(active);
  const title = () => {
    const shown = active();
    return shown ? name(shown) : lists().length === 1 ? name(lists()[0]!) : "To-do";
  };
  const verdict = () => (active() ? `${openCount(active())} open` : "All done");
  const addable = () => lists().some((entity) => can(entity, CREATE));

  return (
    <Show when={lists().length}>
      <article
        class="rb-card rb-card--todo"
        data-done={total() === 0}
        {...openable(() => props.onOpen(), "To-do lists")}
      >
        <header class="rb-card-head">
          <span class="rb-todo-badge">
            <Icon icon={active() ? listIcon(active()!) : "mdi:check-all"} width="18" />
          </span>
          <div class="rb-card-titles">
            <h3 class="rb-card-name rb-truncate">{title()}</h3>
            <span class="rb-card-verdict rb-truncate">{verdict()}</span>
          </div>
          <Show
            when={list.last()}
            fallback={
              <Show when={addable()}>
                <button
                  type="button"
                  class="rb-todo-plus"
                  aria-label="Add an item"
                  title="Add an item"
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onOpen(true);
                  }}
                >
                  <Icon icon="mdi:plus" width="18" />
                </button>
              </Show>
            }
          >
            {(last) => (
              <button
                type="button"
                class="rb-todo-plus"
                data-undo="true"
                aria-label={`Put ${last().item.summary} back`}
                title={`Put ${last().item.summary} back`}
                onClick={(event) => {
                  event.stopPropagation();
                  list.undo();
                }}
              >
                <Icon icon="mdi:undo-variant" width="17" />
              </button>
            )}
          </Show>
        </header>

        <Show when={busy().length > 1}>
          <Chips lists={busy()} name={name} active={active()?.id} onPick={choose} />
        </Show>

        <Show
          when={active()}
          fallback={
            <div class="rb-todo-clear">
              <Icon icon="mdi:check-circle-outline" width="34" />
              <span>{lists().length === 1 ? "Nothing on the list" : `Nothing on ${lists().length} lists`}</span>
            </div>
          }
        >
          <div class="rb-todo-rows">
            {/* As many as the tallest tile can show, twice over for its two columns. */}
            <Keyed each={list.items().slice(0, 40)} by={(item) => item.uid}>
              {(item) => (
                <div class="rb-todo-row" data-done={list.ticked().includes(item.uid)}>
                  <button
                    type="button"
                    class="rb-todo-tick"
                    disabled={!can(active(), UPDATE)}
                    aria-label={`Tick off ${item.summary}`}
                    onPointerDown={swallow}
                    onClick={(event) => {
                      event.stopPropagation();
                      list.tick(item);
                    }}
                  >
                    <span class="rb-todo-box">
                      <Icon icon="mdi:check" width="12" />
                    </span>
                  </button>
                  <span class="rb-todo-what rb-truncate">{item.summary}</span>
                  <Show when={item.due}>
                    {(due) => <small data-late={dueOf(due()).late}>{dueOf(due()).text}</small>}
                  </Show>
                </div>
              )}
            </Keyed>
          </div>
        </Show>

        <Half
          icon={active() ? listIcon(active()!) : "mdi:check-all"}
          name={title()}
          status={active() ? list.items().slice(0, 4).map((item) => item.summary).join(", ") || verdict() : verdict()}
          value={active() ? openCount(active()) : undefined}
          tone={GREEN}
          lit={total() > 0}
        />
      </article>
    </Show>
  );
}

/** The overlay: every list, and the chosen one in full. */
export function TodoPanel(props: { ids: string[]; house: EntityView[]; adding?: boolean }) {
  const { lists, name } = useLists(() => props.ids, () => props.house);
  const active = createMemo(
    () => lists().find((list) => list.id === chosen()) ?? lists().find((list) => openCount(list) > 0) ?? lists()[0],
  );
  /* Opened on the list the card shows, which may not be the one chosen: that
     one can be empty. From there on, whichever is picked. */
  onMount(() => {
    const first = active();
    if (first && openCount(first) === 0) {
      const next = lists().find((list) => openCount(list) > 0);
      if (next) choose(next.id);
    }
  });
  const list = useList(active);
  const [draft, setDraft] = createSignal("");
  const [note, setNote] = createSignal<string | undefined>();
  createEffect(on(() => active()?.id, () => setNote(undefined)));
  let field: HTMLInputElement | undefined;
  onMount(() => {
    if (props.adding) field?.focus({ preventScroll: true });
  });

  const add = () => {
    const text = draft().trim();
    if (!text) return;
    setDraft("");
    setNote(undefined);
    void list.add(text).then((arrived) => {
      if (arrived) return;
      setNote(`"${text}" could not be added.`);
      if (!draft()) setDraft(text);
    });
  };

  return (
    <div class="rb-todo-panel" data-many={lists().length > 1}>
      <Show when={lists().length > 1}>
        <Chips lists={lists()} name={name} active={active()?.id} onPick={choose} />
      </Show>

      <section class="rb-todo">
        <h3 class="rb-todo-title">
          <span class="rb-truncate">{active() ? name(active()!) : "No list"}</span>
          <small>{openCount(active()) ? `${openCount(active())} open` : "All done"}</small>
        </h3>

        {/* Not a <form>: the sealed engine of Dash 1.5 draws only an allowlist
            of elements, without <form>, so the row never showed. Enter in the
            field and the button both add. */}
        <Show when={can(active(), CREATE)}>
          <div class="rb-todo-add">
            <input
              ref={field}
              type="text"
              placeholder="Add to the list"
              aria-label="Add to the list"
              value={draft()}
              onInput={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
            />
            <button type="button" aria-label="Add" disabled={!draft().trim()} onClick={add}>
              <Icon icon="mdi:plus" width="18" />
            </button>
          </div>
        </Show>

        <Show when={note()}>
          <p class="rb-todo-note">{note()}</p>
        </Show>
        <Show when={list.last()}>
          {(last) => (
            <div class="rb-todo-undo">
              <Icon icon="mdi:check" width="15" />
              <span class="rb-truncate">{last().item.summary}</span>
              <button type="button" onClick={list.undo}>Undo</button>
            </div>
          )}
        </Show>

        <div class="rb-todo-items">
          <Keyed each={list.items()} by={(item) => item.uid}>
            {(item) => (
              <button
                type="button"
                class="rb-todo-item"
                disabled={!can(active(), UPDATE)}
                data-done={list.ticked().includes(item.uid)}
                onClick={() => list.tick(item)}
              >
                <span class="rb-todo-box">
                  <Icon icon="mdi:check" width="13" />
                </span>
                <span class="rb-todo-text">
                  <span>{item.summary}</span>
                  <Show when={item.description}>
                    <small class="rb-truncate">{item.description}</small>
                  </Show>
                </span>
                <Show when={item.due}>
                  {(due) => <small class="rb-todo-due" data-late={dueOf(due()).late}>{dueOf(due()).text}</small>}
                </Show>
              </button>
            )}
          </Keyed>
          <Show when={list.loaded() && !list.items().length}>
            <div class="rb-todo-clear">
              <Icon icon="mdi:check-circle-outline" width="34" />
              <span>Nothing on the list</span>
            </div>
          </Show>
        </div>
      </section>
    </div>
  );
}
