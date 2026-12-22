/*
 * Script Calls: categories, Pre-Activate / Pre-Use, item sheet order
 *
 * Registers this module's script call categories with PF1 and runs two of them
 * at the hook points provided by dialog-hooks.mjs:
 *  - preActivate -> pf1PreAttackDialog  (before the dialog opens)
 *  - preUse      -> pf1PostAttackDialog (after the dialog closes, before rolls)
 *
 * A script that throws in either cancels the use, with a notification, as PF1
 * v12 does for its own categories.
 *
 * Also orders the item sheet's Script Calls list (Pre-Activate and Pre-Use
 * first, Pre-Toggle beside Toggle, Per Use beside Post-Use) and keeps
 * action-scoped scripts out of its "Invalid category" group.
 *
 * The action-scoped copies of these two categories are chained here rather than
 * registered as separate hook listeners: listeners on the same hook all push
 * into `promises` and are awaited together, which would run them concurrently
 * against one shared object. See action-script-calls.mjs.
 */

import { isScopedCategory, runActionScriptCalls, runCategory } from "./action-script-calls.mjs";

(() => {
"use strict";

const MODULE_ID = "pf1-new-script-hooks";
const CATEGORY_PRE_ACTIVATE = "preActivate";
const CATEGORY_PRE_USE = "preUse";
const CATEGORY_PER_USE = "perUse";

const DEFAULT_ITEM_TYPES = [
  "attack",
  "buff",
  "feat",
  "loot",
  "equipment",
  "implant",
  "consumable",
  "spell",
  "weapon",
];

/** `cancelable`: `shared.reject` stops the category's remaining scripts (and, where it applies, the action). */
const CATEGORIES = {
  [CATEGORY_PRE_ACTIVATE]: {
    itemTypes: DEFAULT_ITEM_TYPES,
    name: "Pre-Activate",
    info: "Runs before the attack dialog opens. Set shared.reject = true to cancel the use, shared.skipDialog = true to skip the dialog.",
    cancelable: true,
  },
  [CATEGORY_PRE_USE]: {
    itemTypes: DEFAULT_ITEM_TYPES,
    name: "Pre-Use",
    info: "Runs after the attack dialog closes and before roll calculations. The chosen options are in shared.config. Set shared.reject = true to cancel the use.",
    cancelable: true,
  },
  [CATEGORY_PER_USE]: {
    itemTypes: DEFAULT_ITEM_TYPES,
    name: "Per Use",
    info: "Runs once for each attack or use on the card, after the Use scripts. `use` holds { index, total, chatAttack, sequential }.",
    cancelable: true,
  },
  turnStart: {
    itemTypes: DEFAULT_ITEM_TYPES,
    name: "Turn Start",
    info: "Runs at the start of this actor's turn in combat.",
  },
  turnEnd: {
    itemTypes: DEFAULT_ITEM_TYPES,
    name: "Turn End",
    info: "Runs at the end of this actor's turn in combat.",
  },
  preToggle: {
    itemTypes: ["buff"],
    name: "Pre-Toggle",
    info: "Runs before a buff's active state changes. Set shared.reject = true to cancel the toggle.",
    cancelable: true,
  },
  create: {
    itemTypes: [...DEFAULT_ITEM_TYPES, "class", "race", "container"],
    name: "Create",
    info: "Runs when the item is added to an actor (e.g. dropped from a compendium).",
  },
  delete: {
    itemTypes: [...DEFAULT_ITEM_TYPES, "class", "race", "container"],
    name: "Delete",
    info: "Runs when the item is removed from an actor (e.g. deleted from the sheet).",
  },
};

// ---- Register script call categories ---- //

Hooks.on("pf1.register.ScriptCalls", (registry) => {
  for (const [id, data] of Object.entries(CATEGORIES)) {
    try {
      registry.register(MODULE_ID, id, data);
    } catch (err) {
      console.warn(`${MODULE_ID} | Script call category "${id}" not registered:`, err);
    }
  }
});

// ---- Item sheet order ---- //

// No hook reaches this list: PF1 builds it per part (`_preparePartContext("advanced")`),
// after `preRender` and before the HTML. A wrap of the method keeps this a data change.
Hooks.once("ready", () => {
  if (!game.modules.get("lib-wrapper")?.active) {
    console.warn(`${MODULE_ID} | libWrapper is required for script call ordering. Feature disabled.`);
    return;
  }

  libWrapper.register(
    MODULE_ID,
    "pf1.applications.item.abstract.ItemSheetPF.prototype._prepareScriptCalls",
    prepareScriptCallsWrapper,
    "WRAPPER"
  );
});

// ---- Hook handlers ---- //

/**
 * Run a category's item-level then action-scoped scripts. A throw cancels the
 * use (`shared.reject`) and tells the user; the error is in the console.
 */
async function runForUse(actionUse, category, label) {
  const { item, shared } = actionUse;
  try {
    await runCategory(item, category, {}, shared);
    if (shared.reject) return;
    await runActionScriptCalls(item, actionUse.action?.id, category, shared);
  } catch (err) {
    console.error(`${MODULE_ID} | ${label} script call failed; use cancelled:`, err);
    shared.reject = true;
    ui.notifications.error(`${item.name}: a ${label} script failed, so the use was cancelled. See the console (F12).`);
  }
}

Hooks.on("pf1PreAttackDialog", (actionUse, promises) => {
  if (!actionUse?.item) return;
  actionUse.shared.actionUse = actionUse;
  promises?.push(runForUse(actionUse, CATEGORY_PRE_ACTIVATE, "Pre-Activate"));
});

Hooks.on("pf1PostAttackDialog", (actionUse, config, promises) => {
  if (!actionUse?.item) return;
  actionUse.shared.actionUse = actionUse;
  promises?.push(runForUse(actionUse, CATEGORY_PRE_USE, "Pre-Use"));
});

// ---- Item sheet order ---- //

/**
 * @this {ItemSheetPF}
 * @param {Function} wrapped - `_prepareScriptCalls(context)`, synchronous in PF1 v12
 * @param {object} context - Part context
 */
function prepareScriptCallsWrapper(wrapped, context, ...args) {
  const result = wrapped(context, ...args);
  const calls = context?.scriptCalls;
  if (!calls) return result;

  // Action-scoped scripts belong to their action's sheet, not to "Invalid category".
  if (calls._invalid) {
    calls._invalid.items = calls._invalid.items.filter((sc) => !isScopedCategory(sc.category));
    if (!calls._invalid.items.length) delete calls._invalid;
  }

  const originalOrder = Object.keys(calls);
  const pinnedTop = [CATEGORY_PRE_ACTIVATE, CATEGORY_PRE_USE];
  const reordered = {};

  for (const key of pinnedTop) {
    if (calls[key]) reordered[key] = calls[key];
  }

  // Remaining in original order; preToggle goes immediately before toggle, and
  // perUse immediately before postUse: each belongs beside the category it splits.
  for (const key of originalOrder) {
    if (reordered[key]) continue;
    if (key === "preToggle" || key === CATEGORY_PER_USE) continue; // placed below

    if (key === "toggle" && calls.preToggle) reordered.preToggle = calls.preToggle;
    if (key === "postUse" && calls[CATEGORY_PER_USE]) reordered[CATEGORY_PER_USE] = calls[CATEGORY_PER_USE];

    reordered[key] = calls[key];
  }

  // Fallbacks: if the anchor category is not shown (PF1 hides empty ones), append.
  if (!reordered.preToggle && calls.preToggle) reordered.preToggle = calls.preToggle;
  if (!reordered[CATEGORY_PER_USE] && calls[CATEGORY_PER_USE]) reordered[CATEGORY_PER_USE] = calls[CATEGORY_PER_USE];

  // "Invalid category" stays last.
  if (reordered._invalid) {
    const invalid = reordered._invalid;
    delete reordered._invalid;
    reordered._invalid = invalid;
  }

  // Empty (only scoped scripts): the template shows PF1's own "no scripts" line.
  context.scriptCalls = reordered;
  return result;
}

})();
