# a2ui for Claude Code

A Claude Code mod that lets Claude answer with A2UI 1.0 (Agent-to-User Interface) cards in the chat. Claude uses a card for a choice, a short form or a compact summary. Explanations stay as text.

When you press a button on a card, the mod sends the A2UI action back to Claude as a new message. The action holds the values from the card's fields.

## Install

At the prompt of a terminal session:

```
/plugin install a2ui --marketplace DusanLuketic/a2ui-claude-code
```

Answer `y` to add the marketplace, then select a scope.

From a shell:

```
claude plugin install a2ui --marketplace DusanLuketic/a2ui-claude-code
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `DusanLuketic/a2ui-claude-code`, then **Add plugin**.

## How it works

- The mod adds the tool `mcp__a2ui__render`. Claude sends A2UI 1.0 messages to it: `createSurface`, `updateComponents`, `updateDataModel` and `deleteSurface`.
- The mod checks the messages. If they are not correct (for example, no component has the id `root`), the tool refuses the call and gives the reason, so Claude can send the call again.
- The mod keeps each card in the session state and draws it under the tool call row. A later `updateDataModel` or `updateComponents` with the same `surfaceId` changes a card that is already drawn.
- The mod adds a short guide to the system prompt. The guide tells Claude when to use a card and when to use text.

## Supported components

`Row`, `Column`, `List` (with a template for items from the data model), `Card`, `Divider`, `Text`, `Button`, `TextField`, `CheckBox`, `ChoicePicker`.

Other components show as a dim placeholder, for example `[Image: pic]`.

## Action message

A press sends a message that ends with this text:

```
A2UI action:
{"version":"1.0","action":{"name":"pick_name","surfaceId":"mod_name","sourceComponentId":"opt_a","timestamp":"...","context":{"name":"Kartica","note":""}}}
```

## Development

```
claude plugin validate .
claude plugin test .
```

## License

MIT
