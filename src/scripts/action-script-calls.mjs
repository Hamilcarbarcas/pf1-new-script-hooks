/*
 * Action-Scoped Script Calls, and the category runner every file here uses
 *
 * Repeats a subset of the script call categories on each action's sheet (Misc
 * tab, at the bottom). Scripts entered there only fire when *that* action is
 * used, unlike the item-level lists which fire for every action on the item.
 *
 *  - Pre-Activate -> pf1PreAttackDialog  (before the dialog opens)
 *  - Pre-Use      -> pf1PostAttackDialog (after the dialog closes)
 *  - Use          -> ActionUse#executeScriptCalls("use")
 *  - Per Use      -> once per attack row, after Use
 *  - Post-Use     -> ActionUse#executeScriptCalls("postUse")
 *
 * Storage: these are ordinary script calls in the parent item's
 * `system.scriptCalls`, tagged with a synthetic category of the form
 * `action:<actionId>:<category>`. Actions are data models with a closed schema
 * and no flags field, so there is nowhere on the action itself to put them.
 * The synthetic category is never registered, so PF1 would list these under
 * "Invalid category" on the item sheet; script-calls.mjs takes them out there,
 * and the script editor guard below keeps the editor from moving them.
 */

import { keepIds } from "../common/migration/keep-ids.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";
import { collapseActionScriptCalls } from "./script-calls-collapse.mjs";

const MODULE_ID = "pf1-new-script-hooks";

// Our script categories name actions by id: PF1 v12 must keep the ids when it converts v11 data.
Hooks.once("init", keepIds);

/** Category prefix marking a script call as belonging to a single action. */
const SCOPE_PREFIX = "action:";

/** The categories repeated on the action sheet, in display order. */
const ACTION_CATEGORIES = [
  {
    id: "preActivate",
    name: "Pre-Activate",
    info: "Runs before the attack dialog opens, for this action only.",
  },
  {
    id: "preUse",
    name: "Pre-Use",
    info: "Runs after the attack dialog closes and before roll calculations, for this action only.",
  },
  {
    id: "use",
    name: "Use",
    info: "Runs after attacks are generated and before the chat card is posted, for this action only.",
  },
  {
    id: "perUse",
    name: "Per Use",
    info: "Runs once per attack or use on the card, for this action only.",
  },
  {
    id: "postUse",
    name: "Post-Use",
    info: "Runs after the chat card has been posted, for this action only.",
  },
];

const CATEGORY_IDS = new Set(ACTION_CATEGORIES.map((c) => c.id));

/** Fires once per row rather than once per use; see runPerUse. */
const CATEGORY_PER_USE = "perUse";

/* -------------------------------------------- */
/*  Category helpers                            */
/* -------------------------------------------- */

/**
 * Synthetic category id for one action + one category.
 *
 * @param {string} actionId - Action id
 * @param {string} category - Base category id, e.g. "preUse"
 * @returns {string} - Stored category id
 */
export const scopedCategory = (actionId, category) => `${SCOPE_PREFIX}${actionId}:${category}`;

/**
 * Prefix shared by every scoped category of one action.
 *
 * @param {string} actionId - Action id
 * @returns {string} - Category prefix
 */
export const scopePrefix = (actionId) => `${SCOPE_PREFIX}${actionId}:`;

/** Is this stored category an action-scoped one? */
export const isScopedCategory = (category) => typeof category === "string" && category.startsWith(SCOPE_PREFIX);

/** `action:<id>:<category>` -> `<category>`, or null when it is not scoped. */
const baseCategory = (stored) => (isScopedCategory(stored) ? stored.slice(stored.lastIndexOf(":") + 1) : null);

/* -------------------------------------------- */
/*  Execution                                   */
/* -------------------------------------------- */

/**
 * Run one category of an item's script calls.
 *
 * A registered category goes through PF1's `ItemPF#_executeScriptCalls`: internal,
 * but it is where ckl-roll-bonuses adds the scripts its Script Call bonus grants
 * from other items. Reading `item.scriptCalls` here would miss those. PF1 sets
 * `shared.item ??= item`, so `item` and `actor` are passed explicitly, and a
 * `shared` handed across several items does not give every script the first one.
 *
 * Action-scoped scripts sit under an unregistered category, which PF1's runner
 * refuses, so they run here on `ScriptCall#execute` with the same rules (priority
 * order, a `reject` stops a cancelable category, a throw propagates).
 *
 * @param {ItemPF} item - Item owning the script calls
 * @param {string} category - Registered category id (decides `cancelable`, and is what scripts see)
 * @param {object} [extraParams={}] - Extra variables for the script scope
 * @param {object} [shared={}] - Shared data object
 * @param {string} [stored=category] - Category the scripts are stored under
 * @returns {Promise<object>} - The shared object
 */
export async function runCategory(item, category, extraParams = {}, shared = {}, stored = category) {
  if (!item) return shared;
  const scope = { item, actor: item.actor ?? null, ...extraParams };

  if (stored === category) {
    await item._executeScriptCalls(category, scope, shared);
    return shared;
  }

  const scripts = [...(item.scriptCalls ?? [])]
    .filter((sc) => sc.category === stored)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  if (!scripts.length) return shared;

  const cancelable = pf1.registry.scriptCalls.get(category)?.cancelable === true;
  shared.category = category;
  for (const sc of scripts) {
    try {
      await sc.execute(shared, scope);
    } catch (error) {
      console.error(`${MODULE_ID} | Script call "${sc.name}" failed in "${stored}" on ${item.name} [${item.uuid}]\n`, error);
      throw new Error(`Error occurred while executing a "${category}" script call`, { cause: error });
    }
    if (cancelable && shared.reject) break;
  }
  return shared;
}

/**
 * Execute the action-scoped script calls of one category.
 *
 * Scripts see the plain category in `shared.category` (as in an item-level
 * list) and `shared.actionScoped === true` while they run.
 *
 * @param {ItemPF} item - Item owning the script calls
 * @param {string} actionId - Action being used
 * @param {string} category - Base category id, e.g. "preUse"
 * @param {object} [shared={}] - Shared data object, passed through from the item-level calls
 * @param {object} [extraParams={}] - Extra variables for the script scope
 * @returns {Promise<object>} - The shared object
 */
export async function runActionScriptCalls(item, actionId, category, shared = {}, extraParams = {}) {
  if (!item || !actionId || !CATEGORY_IDS.has(category)) return shared;
  shared.actionScoped = true;
  try {
    await runCategory(item, category, extraParams, shared, scopedCategory(actionId, category));
  } finally {
    shared.actionScoped = false;
  }
  return shared;
}

/* -------------------------------------------- */
/*  Wrappers                                    */
/* -------------------------------------------- */

// Published at setup so a module resolving its own use loop can fire Per Use itself, and
// astora-mod's chat buttons can run the Chat Button category.
Hooks.once("setup", () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = { ...(mod.api ?? {}), runPerUse, runActionScriptCalls, runCategory };
});

Hooks.once("ready", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.warn(`${MODULE_ID} | libWrapper is required for action-scoped script calls. Feature disabled.`);
    return;
  }

  // Use / Post-Use. Both go through the one public ActionUse funnel, which knows the action.
  libWrapper.register(
    MODULE_ID,
    "pf1.components.ActionUse.prototype.executeScriptCalls",
    actionUseScriptCallsWrapper,
    "WRAPPER"
  );
});

/**
 * Run this action's own `use` / `postUse` scripts after the item-level ones,
 * then Per Use once per attack row.
 *
 * pf1-sequential-attacks rolls each attack as a use of its own. There `use` runs
 * on the action's first roll only and `postUse` once the sequence is over, while
 * Per Use still runs for every attack, counted across the whole sequence.
 *
 * Fires `pf1ScriptCallsRun(actionUse, category)` once the item's and the action's
 * scripts of the category have run, before Per Use.
 *
 * @this {ActionUse}
 * @param {Function} wrapped - Wrapped function
 * @param {"use"|"postUse"} category - Script call category (required by PF1 v12)
 * @param {...*} args - Remaining arguments
 * @returns {Promise<*>} - Wrapped result
 */
async function actionUseScriptCallsWrapper(wrapped, category, ...args) {
  const result = await wrapped(category, ...args);

  if (category !== "use" && category !== "postUse") return result;

  const shared = this.shared;

  // An item-level `use` script already cancelled; don't pile on.
  if (category === "use" && shared.reject) return result;

  const step = shared.useOptions.sequentialAttacks?.step ? shared.useOptions.sequentialAttacks : null;
  if (category === "postUse" && step && !step.ending) return result;

  try {
    if (!step || category === "postUse" || step.first) {
      await runActionScriptCalls(this.item, this.action?.id, category, shared);
    }
  } catch (err) {
    // `use` aborts the action (PF1 lets the throw propagate); `postUse` runs
    // after the card is posted, so swallowing keeps the rest of the flow intact.
    if (category === "use") throw err;
    console.error(`${MODULE_ID} | Post-Use action script call failed:`, err);
  }

  Hooks.callAll("pf1ScriptCallsRun", this, category);

  // Per Use rides the `use` pass: by here the chat attacks exist, their effect
  // notes and the card's footnotes are in, and the `use` scripts have had their
  // say.
  if (category === "use" && !shared.reject) {
    const rows = shared.chatAttacks ?? [];
    const { index = 0, total = rows.length } = (step && shared.sequentialAttack) || {};
    for (let i = 0; i < rows.length; i++) {
      await runPerUse(this, { index: index + i, total, chatAttack: rows[i], sequential: !!step });
      if (shared.reject) break;
    }
  }

  return result;
}

/* -------------------------------------------- */
/*  Per Use                                     */
/* -------------------------------------------- */

/**
 * Run the Per Use scripts for one attack or use on a card.
 *
 * Called once per row by the `use` wrapper above, for an ordinary card and for
 * each card of a pf1-sequential-attacks sequence alike.
 *
 * Unlike `use`, a throw here is logged and swallowed rather than aborting. This
 * fires *during* resolution, N times, with rows already rolled; cancelling on
 * the third of five would leave a half-resolved action. `shared.reject` is the
 * deliberate way to stop, and it is honored between rows.
 *
 * @param {ActionUse} actionUse - The in-flight use.
 * @param {object} context - Row context.
 * @param {number} [context.index=0] - 0-based row index.
 * @param {number} [context.total=1] - Total rows in the whole use or sequence.
 * @param {ChatAttack|null} [context.chatAttack] - The row this call is for.
 * @param {boolean} [context.sequential=false] - Resolving one card at a time.
 * @returns {Promise<void>}
 */
export async function runPerUse(actionUse, { index = 0, total = 1, chatAttack = null, sequential = false } = {}) {
  const item = actionUse?.item;
  const shared = actionUse?.shared;
  if (!item || !shared) return;

  const use = { index, total, chatAttack, sequential };
  const priorCategory = shared.category;
  shared.use = use;

  try {
    await runCategory(item, CATEGORY_PER_USE, { use }, shared);
    if (!shared.reject) {
      await runActionScriptCalls(item, actionUse.action?.id, CATEGORY_PER_USE, shared, { use });
    }
  } catch (err) {
    console.error(`${MODULE_ID} | Per Use script call failed on use ${index + 1}/${total}:`, err, item);
  } finally {
    delete shared.use;
    shared.category = priorCategory;
  }
}

/* -------------------------------------------- */
/*  Housekeeping: deleted and duplicated actions */
/* -------------------------------------------- */

/**
 * Item uuid -> source action id, set only while PF1's Duplicate Action handler
 * runs. The handler's own update is the one that adds the copy.
 *
 * @type {Map<string, string>}
 */
const duplicating = new Map();

/**
 * PF1's sheet actions are a static table read when the window is built, so a
 * wrap of `_onDuplicateAction` would never be called. Replace the table entry
 * instead; it marks the item for the length of the original handler.
 */
Hooks.once("init", () => {
  const actions = pf1.applications.item.abstract.ActionItemSheetPF?.DEFAULT_OPTIONS?.actions;
  const original = actions?.duplicateAction;
  if (typeof original !== "function") {
    console.warn(`${MODULE_ID} | Duplicate Action handler not found; scripts will not follow duplicated actions.`);
    return;
  }
  actions.duplicateAction = async function duplicateActionWithScripts(event, target) {
    const sourceId = target?.closest(".item[data-action-id]")?.dataset.actionId;
    const uuid = this.item?.uuid;
    if (sourceId && uuid) duplicating.set(uuid, sourceId);
    try {
      return await original.call(this, event, target);
    } finally {
      if (uuid) duplicating.delete(uuid);
    }
  };
});

/**
 * Inside the same database write as the action change:
 *  - a deleted action takes its scoped scripts with it;
 *  - a duplicated action (see above) gets copies of its source's scripts.
 */
Hooks.on("preUpdateItem", (item, changes) => {
  try {
    const actions = foundry.utils.getProperty(changes, "system.actions");
    if (!actions || typeof actions !== "object") return;
    const scripts = [...(item.scriptCalls ?? [])];
    if (!scripts.length) return;

    const writes = {};
    const { ForcedDeletion } = foundry.data.operators;

    // Deleted: PF1 writes `{ [id]: _del }` (Action#delete).
    for (const [id, value] of Object.entries(actions)) {
      if (!(value instanceof ForcedDeletion)) continue;
      const prefix = scopePrefix(id);
      for (const sc of scripts) if (sc.category?.startsWith(prefix)) writes[sc.id] = _del;
    }

    // Duplicated: the one action id this update adds.
    const sourceId = duplicating.get(item.uuid);
    if (sourceId) {
      const added = Object.keys(actions).filter((id) => !item.actions.has(id) && !(actions[id] instanceof ForcedDeletion));
      if (added.length === 1) {
        const prefix = scopePrefix(sourceId);
        const taken = new Set(scripts.map((sc) => sc.id));
        for (const sc of scripts) {
          if (!sc.category?.startsWith(prefix)) continue;
          const data = sc.toObject();
          let id;
          do id = foundry.utils.randomID(8);
          while (taken.has(id));
          taken.add(id);
          writes[id] = { ...data, _id: id, category: scopedCategory(added[0], sc.category.slice(prefix.length)) };
        }
        duplicating.delete(item.uuid);
      }
    }

    if (!Object.keys(writes).length) return;
    changes.system.scriptCalls ??= {};
    Object.assign(changes.system.scriptCalls, writes);
  } catch (err) {
    console.error(`${MODULE_ID} | Failed to carry action script calls through an action change:`, err);
  }
});

/* -------------------------------------------- */
/*  Script editor guard                         */
/* -------------------------------------------- */

/**
 * PF1's script editor lists registered categories only and saves the select's
 * value, so saving a scoped script would move it to the first item-level
 * category. Give its select exactly one option: the stored category.
 */
Hooks.on("renderScriptEditor", (app, element) => {
  const stored = app.scriptCall?.category;
  const base = baseCategory(stored);
  if (!base) return;
  const select = element.querySelector('select[name="category"]');
  if (!select) return;
  const label = ACTION_CATEGORIES.find((c) => c.id === base)?.name ?? base;
  const option = document.createElement("option");
  option.value = stored;
  option.selected = true;
  option.textContent = `${label} (this action)`;
  select.replaceChildren(option);
});

/* -------------------------------------------- */
/*  Action sheet UI                             */
/* -------------------------------------------- */

// Registered at ready so its hook runs after every other module's load-time render hook,
// keeping the section below the Misc tab's other sections instead of among them.
Hooks.once("ready", () => {
  registerSheetSection({
    id: `${MODULE_ID}.action-scripts`,
    host: "action",
    part: "misc",
    when: (app) => !!app.action?.id && !!app.item,
    render: (app) => buildSection(app.item, app.action.id),
    activate: activateSection,
  });
});

/**
 * @param {ActionSheet} app - Action sheet
 * @param {HTMLElement} section - The inserted section
 * @param {{editable: boolean}} state
 */
function activateSection(app, section, { editable }) {
  // Right-click a row to open the editor, read-only sheets included
  section.addEventListener("contextmenu", (event) => {
    const row = event.target.closest(".item.script[data-script-id]");
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    app.item.scriptCalls?.get(row.dataset.scriptId)?.edit({ editable: app.isEditable });
  });

  section.addEventListener("click", (event) => {
    const control = event.target.closest("a.item-control");
    if (!control || control.classList.contains("disabled")) return;
    onScriptCallControl(event, control, app);
  });

  if (editable) {
    // Macro drops. PF1's own drop handler covers the whole window and asks for a category;
    // a drop on one of these lists already names its category, so it stops here.
    for (const list of section.querySelectorAll(".item-groups-list[data-category]")) {
      list.addEventListener("dragover", (event) => event.preventDefault());
      list.addEventListener("drop", (event) => onScriptCallDrop(event, list, app));
    }
  } else {
    for (const el of section.querySelectorAll("a.item-control:not(.item-edit)")) el.remove();
  }

  // Last, so the count the badge carries is of what actually survived above.
  collapseActionScriptCalls(app, section);
}

/**
 * Same markup as PF1's item sheet list (`common-advanced-tab.hbs`), so PF1's
 * styles apply; no `data-action`, which the action sheet would try to dispatch.
 *
 * @param {ItemPF} item - Item owning the script calls
 * @param {string} actionId - Action id
 * @returns {string} - Section markup
 */
function buildSection(item, actionId) {
  const isGM = game.user.isGM;
  const owner = item.isOwner;

  const lists = ACTION_CATEGORIES.map(({ id, name, info }) => {
    const stored = scopedCategory(actionId, id);
    const scripts = [...(item.scriptCalls ?? [])]
      .filter((sc) => sc.category === stored && !sc.hide)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    const rows = scripts
      .map(
        (sc) => `
        <li class="item script flexrow" data-script-id="${esc(sc.id)}">
          <div class="item-image no-hover" ${sc.img ? `style="background-image: url(&quot;${esc(sc.img)}&quot;)"` : ""}></div>
          <div class="item-name"><h4>${esc(sc.name)}</h4></div>
          <div class="item-detail item-priority">${esc(String(sc.priority ?? 0))}</div>
          ${
            isGM
              ? `<div class="item-detail item-hidden">
                   <a class="item-control item-hide toggle-hidden">
                     <i class="fa-solid ${sc.hidden ? "fa-check is-visible" : "fa-times is-hidden"} fa-fw" inert></i>
                   </a>
                 </div>`
              : ""
          }
          <div class="item-controls">
            <a class="item-control item-edit" data-tooltip="PF1.ScriptCall.Control.Edit"><i class="fa-solid fa-edit fa-fw" inert></i></a>
            ${
              owner
                ? `<a class="item-control item-delete" data-tooltip="PF1.ScriptCall.Control.Delete"><i class="fa-solid fa-trash" inert></i></a>`
                : ""
            }
          </div>
        </li>`
      )
      .join("");

    return `
      <ol class="item-groups-list" data-category="${esc(stored)}">
        <ol class="item-list">
          <li class="item-list-header">
            <i class="item-image no-hover fa-solid fa-info fa-fw item-info" data-tooltip="${esc(info)}"></i>
            <div class="item-name"><h3>${esc(name)}</h3></div>
            <div class="item-detail item-priority">
              <i class="fa-solid fa-sort-numeric-down-alt" data-tooltip="PF1.Priority"></i>
            </div>
            ${
              isGM
                ? `<div class="item-detail item-hidden"><i class="fa-solid fa-eye-slash" data-tooltip="PF1.Hidden"></i></div>`
                : ""
            }
            <div class="item-controls">
              ${
                owner
                  ? `<a class="item-control item-create" data-kit-edit data-tooltip="PF1.ScriptCall.Control.Create"><i class="fa-solid fa-plus" inert></i></a>`
                  : ""
              }
            </div>
          </li>
          ${rows}
        </ol>
      </ol>`;
  }).join("");

  // The body wrapper is what the collapse kit shows and hides; the hint goes
  // inside it, being no use while the section is shut.
  return `
  <div class="nsh-action-script-calls">
    <h3 class="form-header">${esc(game.i18n.localize("PF1.ScriptCall.many"))}</h3>
    <div class="nsh-collapse-body">
      <p class="hint">Scripts here run only when this action is used, in addition to the item's own lists.</p>
      ${lists}
    </div>
  </div>`;
}

/**
 * Create / edit / delete / hide, mirroring the item sheet's script call actions.
 * The item update re-renders this sheet (ItemPF#render renders an item's
 * actions on any `system` change), which rebuilds the section.
 *
 * @param {PointerEvent} event - Click event
 * @param {HTMLElement} control - The clicked control
 * @param {ActionSheet} app - Action sheet
 */
async function onScriptCallControl(event, control, app) {
  event.preventDefault();
  event.stopPropagation();

  const item = app.item;
  const category = control.closest(".item-groups-list[data-category]")?.dataset.category;
  const script = item.scriptCalls?.get(control.closest(".item.script")?.dataset.scriptId);

  // Edit is allowed read-only, like PF1's
  if (control.classList.contains("item-edit")) {
    return script?.edit({ editable: app.isEditable });
  }
  if (!app.isEditable) return;

  // Save pending action edits first
  await app.submit();

  if (control.classList.contains("item-create")) {
    if (!category) return;
    const created = await pf1.models.components.ScriptCall.create([{ category, type: "script" }], { parent: item });
    for (const sc of created ?? []) sc.edit();
    return;
  }

  if (!script) return;

  if (control.classList.contains("item-delete")) {
    const skip = pf1.utils.internal.getSkipDialog("skipDestructivePrompts", event.shiftKey);
    const confirmed =
      skip ||
      (await foundry.applications.api.DialogV2.confirm({
        window: { title: game.i18n.format("PF1.ScriptCall.Delete.Title", { script: script.name }), icon: "fa-solid fa-trash" },
        content: `<p>${game.i18n.format("PF1.ScriptCall.Delete.Confirm", { item: esc(item.name) })}</p>`,
        modal: true,
      }));
    if (confirmed) await script.delete();
    return;
  }

  if (control.classList.contains("item-hide")) {
    return script.update({ hidden: !script.hidden });
  }
}

/**
 * Create a macro-type script call from a dropped macro, in the list it was dropped on.
 *
 * @param {DragEvent} event - Drop event
 * @param {HTMLElement} list - The list dropped on
 * @param {ActionSheet} app - Action sheet
 */
async function onScriptCallDrop(event, list, app) {
  const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
  if (data?.type !== "Macro" || !data.uuid) return;
  event.preventDefault();
  event.stopPropagation();

  const category = list.dataset.category;
  if (!category) return;

  await app.submit(); // Save pending action edits first
  return pf1.models.components.ScriptCall.create([{ type: "macro", value: data.uuid, category }], {
    parent: app.item,
  });
}

/**
 * @param {string} value - Untrusted string
 * @returns {string} - HTML-escaped string
 */
function esc(value) {
  return foundry.utils.escapeHTML(String(value ?? ""));
}
