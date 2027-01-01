# PF1 New Script Hooks

A Foundry VTT module for the PF1 system that adds new hook points and script call categories for item actions, combat turn events, and buff toggling.

**Version:** 1.5.0  
**Foundry VTT Compatibility:** v14 (PF1 v12)  
**Manifest URL:** `https://github.com/Hamilcarbarcas/pf1-new-script-hooks/releases/latest/download/module.json`

## Features
![Example](assets/script-hooks-example.png)

---

### Dialog Hooks

Fires two new hooks around PF1's attack dialog. PF1 itself has no hook before its dialog that it waits for, so these are the place for setup that must finish first:

- **`pf1PreAttackDialog(actionUse, promises)`**: fires immediately before the attack dialog opens.
- **`pf1PostAttackDialog(actionUse, config, promises)`**: fires immediately after the attack dialog closes, before PF1 applies the chosen options.

`config` is `actionUse.shared.config`, the options PF1 is about to apply (`powerAttack`, `haste`, `rapidShot`, `areaTemplate`, `attackBonus`, `dice` and so on). It is the live object: change values in it, never replace it.

Both hooks pass a `promises` array as the last argument. Async handlers can push a promise into this array and the module waits for all of them before continuing, so every change is in place before the options are used. A promise that fails is logged and does not stop the others. Synchronous handlers can simply ignore the extra argument.

Both fire whether or not the dialog is actually shown. When it is skipped (shift-click, the *Skip action prompt* setting, or `skipDialog: true`), `config` holds PF1's defaults for the use.

Between the two:

- **`pf1AttackDialogResolved(actionUse, config, promises)`**: fires once the options are known, before `pf1PostAttackDialog`. Setting `actionUse.shared.reject = true` here cancels the action as if the dialog had been closed: Pre-Use does not run and nothing is spent.

To resume a use whose options were chosen earlier, set **`actionUse.shared.resumeConfig`** to a copy of that use's `shared.config`, from the `pf1.action.init` hook at the latest. It is applied before PF1 builds the attacks, so extra attacks such as Haste come back too. Pre-Activate, the dialog and `pf1AttackDialogResolved` are skipped; `pf1PostAttackDialog` and Pre-Use run. Ammunition picked in a dialog is stored on the attacks, not in `config`, so a module that saves a use saves that separately.

---

### Script Call Categories

All categories appear in the script calls list on item sheets for easy access.

#### Pre-Activate (`preActivate`) — buff, feat, and all action item types
Runs before the attack dialog opens. Use for setup logic that needs to happen before the user sees the dialog. Also runs when the dialog is skipped.

**`shared` API:**
| Flag | Effect |
|---|---|
| `shared.reject = true` | Cancels the action entirely. The dialog never opens and `ActionUse.process()` aborts. |
| `shared.skipDialog = true` | Skips the attack dialog but continues the action with the default options. On a use that skips the dialog anyway it is already `true`; setting it to `false` shows the dialog after all. |

A script that throws an error cancels the use, and the user sees a message. Details are in the console.

---

#### Pre-Use (`preUse`) — buff, feat, and all action item types
Runs after the attack dialog closes and before roll calculations begin. Use it to act on the user's dialog choices (e.g. injecting attack/damage bonuses, setting flags).

The chosen options are in `shared.config` (also in scope as `config` in the hook), for example `shared.config.powerAttack`. When the dialog was skipped it runs at the same point, and `shared.config` holds the defaults. A script that throws an error cancels the use, and the user sees a message.

**`shared` API:**
| Flag | Effect |
|---|---|
| `shared.reject = true` | Cancels the action after the dialog. |
| `shared.attackBonus.push(...)` | Adds a bonus to all attacks. |
| `shared.firstAttackBonus.push(...)` | Adds a bonus to the first attack only (sequential attacks module). |
| `shared.firstAttackDamageBonus.push(...)` | Adds a damage bonus to the first attack only (sequential attacks module). |

---

#### Per Use (`perUse`) — buff, feat, and all action item types
Runs **once for every attack or use on the card**, rather than once per action. A full attack with four iteratives fires it four times; an action repeating itself without attack rolls fires it once per use. An action that resolves a single time fires it once, so a script written here works whatever the action turns out to do.

It runs after the Use scripts, so the attacks are rolled, their damage and effect notes are in, and the card's footnotes are built — but nothing has been posted or spent yet.

**Scope:** the usual `item`, `actor`, `token`, `shared`, `action`, plus `use`:

| Field | Meaning |
|---|---|
| `use.index` | 0-based number of this attack or use. |
| `use.total` | How many there are in the whole action (or the whole sequence). |
| `use.chatAttack` | The `ChatAttack` this call is for — its rolls, damage and notes. |
| `use.sequential` | `true` when pf1-sequential-attacks is resolving one card at a time. |

`shared.targets` is refreshed per attack in sequential mode, so it holds the target *this* use is aimed at, not the one picked at the start. That is what makes per-projectile animation and per-target effects work:

```js
// One bolt per missile, at whatever that missile is aimed at.
const target = shared.targets?.first();
if (!token || !target) return;

new Sequence()
  .effect()
    .file("jb2a.chain_lightning.primary.blue")
    .atLocation(token)
    .stretchTo(target)
    .delay(use.sequential ? 0 : use.index * 250)
  .play();
```

**`shared` API:**
| Flag | Effect |
|---|---|
| `shared.reject = true` | Stops the action. Honoured between uses, so the remaining ones do not run. |

**Errors are logged, not fatal.** Unlike Use, a throw here does not cancel the action. This category fires repeatedly *during* resolution with rolls already made, and aborting on the third of five would leave a half-resolved use; `shared.reject` is the deliberate way out.

**Works with pf1-sequential-attacks**, which rolls each attack as a use of its own. The count and the `use.index` sequence come out the same whether attacks resolve together or one at a time. An action's own Use scripts run on its first roll only, and its Post-Use scripts once, when the sequence ends. Both sides are optional: neither module requires the other.

---

#### Turn Start (`turnStart`) — all item types
Runs at the start of the owning actor's combat turn, after PF1 has processed effect expiration and item recharging for that turn. Buffs that end at this initiative count are ended after it, so a Turn Start script still sees them as active.

Fires on the actor's active owning client. Items inside containers do not fire it.

**Directly available variables:**
| Variable | Description |
|---|---|
| `combat` | The active `CombatPF` document. |
| `combatant` | The `CombatantPF` whose turn is starting. |
| `turn` | The current turn index (0-based). |
| `round` | The current round number. |

---

#### Turn End (`turnEnd`) — all item types
Runs at the end of the owning actor's combat turn, after PF1 has processed effect expiration for that turn.

Fires on the actor's active owning client. Items inside containers do not fire it.

**Directly available variables:**
| Variable | Description |
|---|---|
| `combat` | The active `CombatPF` document. |
| `combatant` | The `CombatantPF` whose turn just ended. |
| `turn` | The turn index of the turn that ended (0-based). |
| `round` | The round number of the turn that ended. |

---

#### Pre-Toggle (`preToggle`) — buff only
Runs before a buff's active state is written to the database — catching manual toggles, script calls to `setActive()`, and duration-based expiration.

**Directly available variables:**
| Variable | Type | Description |
|---|---|---|
| `state` | `boolean` | The new active state being applied (`false` = turning off). |
| `reason` | `string \| null` | `"duration"` when triggered by expiration; `null` for manual toggles. |

**`shared` API:**
| Flag | Effect |
|---|---|
| `shared.reject = true` | Cancels the toggle. The buff's active state is not changed and any existing `toggle` script calls never fire. |

A script that throws an error doesn't cancel the toggle, but the user sees a message.

---

#### Create (`create`) — all item types
Runs once when the item is embedded on an actor — dropped from a compendium or the sidebar, or added programmatically. Uses Foundry's native `createItem` hook. World/compendium-directory items are ignored; only actor-embedded items fire it.

Fires on the client of the user who created the item (the dropper). The item's flags and data are fully readable at this point.

**Directly available variables:**
| Variable | Type | Description |
|---|---|---|
| `item` | `ItemPF` | The newly created item. |
| `actor` | `ActorPF` | The actor the item was added to. |
| `token` | `Token \| undefined` | The actor's active token, if any. |
| `options` | `object` | The creation options passed to Foundry. |
| `userId` | `string` | Id of the user who created the item (equals `game.user.id` here). |

Items inside a container do not fire it; dropping a full backpack fires it for the backpack only.

> **Bulk creation is filtered out.** When a whole actor is created, imported, or duplicated, its items are *not* treated as deliberate additions — the category only fires for items added to an already-existing actor. (The one remaining edge is re-importing data onto an existing actor, which can recreate its items without recreating the actor; guard inside your script if that matters.)

---

#### Delete (`delete`) — all item types
Runs once when the item is removed from an actor — deleted from the sheet or removed programmatically. Uses Foundry's native `deleteItem` hook. World/compendium-directory items are ignored; only actor-embedded items fire it.

Fires on the client of the user who deleted the item. The hook fires *after* removal: the deleted item's data (including its flags and script calls) is still fully readable, but it is no longer in the actor's item collection — so a script that recounts the actor's remaining items sees the post-removal state.

**Directly available variables:**
| Variable | Type | Description |
|---|---|---|
| `item` | `ItemPF` | The item that was removed (detached but fully readable). |
| `actor` | `ActorPF` | The actor the item was removed from. |
| `token` | `Token \| undefined` | The actor's active token, if any. |
| `options` | `object` | The deletion options passed to Foundry. |
| `userId` | `string` | Id of the user who deleted the item (equals `game.user.id` here). |

Items inside a container do not fire it.

> **Bulk deletion is filtered out.** When a whole actor is deleted, its items are *not* treated as deliberate removals — the category only fires for items removed from an actor that continues to exist.

---

### Action-Scoped Script Calls

Every action sheet gets its own **Script Calls** section at the bottom of the **Misc** tab, repeating five of the categories above:

| Category | Fires |
|---|---|
| Pre-Activate | Before the attack dialog opens |
| Pre-Use | After the attack dialog closes, before roll calculations |
| Use | After attacks are generated, before the chat card is posted |
| Per Use | Once for each attack or use on the card, after Use |
| Post-Use | After the chat card has been posted |

The lists behave like the item sheet's: **+** creates a script, the pencil and a **right-click** on a row open the editor, the trash deletes, GMs get the hidden toggle, and **dragging a macro onto a category** adds it as a macro-type entry.

Scripts placed here run **only when that action is used**. Item-level lists still fire for every action, so a script call written on the item and one written on an action both run when that action is used — the item-level list first, then the action's.

`shared` behaves exactly as it does for the item-level lists: `shared.reject`, `shared.skipDialog`, `shared.chatMessage = false` and so on all work the same, and both lists get the same `shared` object, so an item-level script can hand data to an action-scoped one. If an item-level script sets `shared.reject`, the action-scoped list is skipped.

Scripts see the plain category (`preUse`, not the internal scoped id) in `shared.category`, plus `shared.actionScoped = true` while an action-scoped script is running.

**Notes and limitations**

- The **Use** and **Post-Use** categories are core PF1 categories, so an action-scoped list exists for them even though PF1 itself only offers them at item level. **Per Use** is this module’s own, and its action-scoped list runs after the item-level one exactly as the others do — both once per attack.
- Action-scoped scripts are stored on the parent item (in `system.scriptCalls`, under a synthetic `action:<actionId>:<category>` category) because PF1 actions have a closed schema with nowhere to put them. They are hidden from the item sheet's own Script Calls section, deleted along with the action, and copied when an action is duplicated. Saving one in the script editor keeps it in its action's list: the editor offers only that list as its category.
- Copying an *action* between items by hand (e.g. via the console) will not bring its scripts along; copying the whole item does.

---

### Collapsible Script Calls sections

Both **Script Calls** sections — PF1's own on the item sheet's Advanced tab, and the action-scoped one on the action sheet's Misc tab — collapse by clicking their heading.

---

## Compatibility

- **Minimum Foundry Version**: 14
- **Verified Version**: 14.371
- **Required Dependencies**:
  - **libWrapper** (https://github.com/ruipin/fvtt-lib-wrapper)
  - **Pathfinder 1e** system, v12.0 or later

