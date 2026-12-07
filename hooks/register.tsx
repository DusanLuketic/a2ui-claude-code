import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { A2uiComponent, Json as JsonValue, Surface, Surfaces } from '../types'
import {
  SUPPORTED,
  actionText,
  applyMessages,
  boundPointer,
  isObject,
  pointerGet,
  pointerSet,
  resolveBoolean,
  resolveContext,
  resolveStringList,
  resolveText,
} from './protocol'

const TOOL = 'mcp__a2ui__render'
const MAX_DEPTH = 24

const surfacesAtom = atom({ plugin: 'a2ui', key: 'surfaces' } as const, {}, {
  shape: 'surfaces-1',
})

const GUIDE = `# A2UI cards

You can answer with an interactive card by calling the ${TOOL} tool with A2UI 1.0 messages. The card is drawn in the chat under the tool call.

Use a card where it helps the person act or scan:
- a choice between options (buttons, a ChoicePicker),
- a short form (TextField, CheckBox) with a submit Button,
- a compact summary or comparison (Card, Row, Column, List).
Answer in plain text for explanations, reasoning, code and anything long. Do not repeat the card's content in text; one short sentence around it is enough.

Supported components: ${SUPPORTED.join(', ')}. Others draw as a placeholder.
Rules:
- Send createSurface, then updateComponents (one component must have id "root"), then updateDataModel when you bind values.
- Components form a flat list; containers reference children by id ("child", or "children": [ids] or {"path": "/list", "componentId": "template"}).
- Bind values with {"@path": "/pointer"}; inputs (TextField value, CheckBox value, ChoicePicker value as a string list) write back to that path.
- Text.text takes Markdown (use "### " for a heading). Text.variant: "body" or "caption".
- A Button has "child" (a Text id) and "action": {"event": {"name": "...", "context": {...}, "userMessage": "..."}}. Context values may be bindings; they are resolved when pressed.
- A press reaches you as a new user message that ends with "A2UI action:" and the action JSON. Continue from it.
- Reuse a surfaceId with updateDataModel or updateComponents to change a card already drawn; use a new surfaceId for a new card.

Example:
{"messages": [
 {"version": "1.0", "createSurface": {"surfaceId": "pick_plan"}},
 {"version": "1.0", "updateComponents": {"surfaceId": "pick_plan", "components": [
  {"id": "root", "component": "Card", "child": "col"},
  {"id": "col", "component": "Column", "children": ["title", "buttons"]},
  {"id": "title", "component": "Text", "text": "### Which plan?"},
  {"id": "buttons", "component": "Row", "children": ["a", "b"]},
  {"id": "a_label", "component": "Text", "text": "Small"},
  {"id": "a", "component": "Button", "child": "a_label", "variant": "primary", "action": {"event": {"name": "choose_plan", "context": {"plan": "small"}}}},
  {"id": "b_label", "component": "Text", "text": "Large"},
  {"id": "b", "component": "Button", "child": "b_label", "action": {"event": {"name": "choose_plan", "context": {"plan": "large"}}}}
 ]}}
]}`

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    messages: {
      type: 'array',
      minItems: 1,
      description:
        'A2UI 1.0 server-to-client messages, in order: each an object with "version": "1.0" and one of createSurface, updateComponents, updateDataModel, deleteSurface.',
      items: { type: 'object' },
    },
  },
  required: ['messages'],
}

type Draw = {
  els: ReturnType<EngineInterface['ui']['resolve']>
  surface: Surface
  write: (fallback: Surface, pointer: string, value: JsonValue) => Promise<unknown>
  press: (
    surfaceId: string,
    component: A2uiComponent,
    scope: string,
    label: string,
  ) => Promise<void>
}

const withData = (
  all: Surfaces,
  fallback: Surface,
  pointer: string,
  value: JsonValue,
): Surfaces => {
  const current = all[fallback.id] ?? fallback

  return {
    ...all,
    [fallback.id]: {
      ...current,
      dataModel: pointerSet(current.dataModel, pointer, value),
    },
  }
}

type A2uiEvent = { name: string; context?: JsonValue; userMessage?: JsonValue }

const eventOf = (component: A2uiComponent): A2uiEvent | undefined => {
  const action = isObject(component.action) ? component.action : {}
  const event = isObject(action.event) ? action.event : undefined

  return event !== undefined && typeof event.name === 'string'
    ? {
        name: event.name,
        ...(event.context === undefined ? {} : { context: event.context }),
        ...(event.userMessage === undefined
          ? {}
          : { userMessage: event.userMessage }),
      }
    : undefined
}

const keyOf = (surface: Surface, id: string, scope: string) =>
  `${surface.id}:${id}${scope ? `@${scope}` : ''}`

const drawChildren = (
  draw: Draw,
  component: A2uiComponent,
  scope: string,
  depth: number,
): JSX.Element[] => {
  const { children } = component
  if (Array.isArray(children))
    return children
      .filter((id): id is string => typeof id === 'string')
      .map(id => drawNode(draw, id, scope, depth + 1))

  if (
    isObject(children) &&
    typeof children.path === 'string' &&
    typeof children.componentId === 'string'
  ) {
    const base = children.path.startsWith('/')
      ? children.path
      : `${scope}/${children.path}`
    const list = pointerGet(draw.surface.dataModel, base)
    if (!Array.isArray(list)) return []
    const template = children.componentId

    return list
      .slice(0, 200)
      .map((_, index) => drawNode(draw, template, `${base}/${index}`, depth + 1))
  }

  if (typeof component.child === 'string')
    return [drawNode(draw, component.child, scope, depth + 1)]

  return []
}

const labelOf = (draw: Draw, component: A2uiComponent, scope: string) => {
  const child =
    typeof component.child === 'string'
      ? draw.surface.components[component.child]
      : undefined
  if (child !== undefined && child.component === 'Text')
    return resolveText(child.text, draw.surface.dataModel, scope)
  if (typeof component.label === 'string' || isObject(component.label))
    return resolveText(component.label, draw.surface.dataModel, scope)

  return isObject(component.action) && isObject(component.action.event)
    ? String(component.action.event.name ?? 'Button')
    : 'Button'
}

const hasMarkdown = (text: string) =>
  /(^|\n)\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\|)|\*\*|`|\[[^\]]+\]\(/.test(text)

const justifyOf = (value: JsonValue | undefined) => {
  switch (value) {
    case 'center':
      return 'center'
    case 'end':
      return 'flex-end'
    case 'spaceBetween':
      return 'space-between'
    case 'spaceAround':
      return 'space-around'
    case 'spaceEvenly':
      return 'space-evenly'
    default:
      return 'flex-start'
  }
}

const alignOf = (value: JsonValue | undefined) => {
  switch (value) {
    case 'center':
      return 'center'
    case 'end':
      return 'flex-end'
    case 'stretch':
      return 'stretch'
    default:
      return 'flex-start'
  }
}

function drawNode(
  draw: Draw,
  id: string,
  scope: string,
  depth: number,
): JSX.Element {
  const { els, surface, write, press } = draw
  const { Box, Text, Button, Input, Select, Markdown } = els
  const model = surface.dataModel
  const component = surface.components[id]
  if (component === undefined)
    return <Text dimColor>[missing component: {id}]</Text>
  if (depth > MAX_DEPTH) return <Text dimColor>[nested too deep]</Text>
  const key = keyOf(surface, id, scope)

  switch (component.component) {
    case 'Row':
    case 'Column':
    case 'List': {
      const isRow =
        component.component === 'Row' ||
        (component.component === 'List' && component.direction === 'horizontal')

      return (
        <Box
          flexDirection={isRow ? 'row' : 'column'}
          flexWrap={isRow ? 'wrap' : 'nowrap'}
          gap={1}
          justifyContent={justifyOf(component.justify)}
          alignItems={alignOf(component.align)}
        >
          {drawChildren(draw, component, scope, depth)}
        </Box>
      )
    }
    case 'Card':
      return (
        <Box flexDirection="column" borderStyle="round" paddingX={1}>
          {drawChildren(draw, component, scope, depth)}
        </Box>
      )
    case 'Divider':
      return <Text dimColor>{'─'.repeat(24)}</Text>
    case 'Text': {
      const text = resolveText(component.text, model, scope)
      if (hasMarkdown(text)) return <Markdown key={key} text={text} />

      return component.variant === 'caption' ? (
        <Text dimColor>{text}</Text>
      ) : (
        <Text>{text}</Text>
      )
    }
    case 'Button': {
      const label = labelOf(draw, component, scope)

      return (
        <Button
          key={key}
          label={label}
          {...(component.variant === 'primary' ? { variant: 'primary' } : {})}
          onPress={() => press(surface.id, component, scope, label)}
        />
      )
    }
    case 'TextField': {
      const pointer = boundPointer(component.value, scope)
      const save = (value: string) =>
        pointer === undefined ? undefined : write(surface, pointer, value)

      return (
        <Input
          key={key}
          label={resolveText(component.label, model, scope)}
          value={resolveText(component.value, model, scope)}
          {...(typeof component.placeholder === 'string'
            ? { placeholder: component.placeholder }
            : {})}
          {...(component.variant === 'longText' ? { rows: 3 } : {})}
          submitLabel="save"
          onInput={value => void save(value)}
          onSubmit={value => void save(value)}
        />
      )
    }
    case 'CheckBox': {
      const pointer = boundPointer(component.value, scope)
      const isChecked = resolveBoolean(component.value, model, scope)
      const label = resolveText(component.label, model, scope)

      return (
        <Button
          key={key}
          plain
          label={`${isChecked ? '[x]' : '[ ]'} ${label}`}
          onPress={() =>
            pointer === undefined
              ? undefined
              : write(surface, pointer, !isChecked)
          }
        />
      )
    }
    case 'ChoicePicker': {
      const pointer = boundPointer(component.value, scope)
      const selected = resolveStringList(component.value, model, scope)
      const options = (Array.isArray(component.options) ? component.options : [])
        .filter(isObject)
        .filter(option => typeof option.value === 'string')
        .map(option => ({
          value: option.value as string,
          label: resolveText(option.label, model, scope) || (option.value as string),
        }))
      const title = resolveText(component.label, model, scope)
      if (options.length === 0) return <Text dimColor>{title}</Text>

      if (component.variant === 'multipleSelection')
        return (
          <Box flexDirection="column">
            {title !== '' && <Text>{title}</Text>}
            {options.map(option => {
              const isOn = selected.includes(option.value)

              return (
                <Button
                  key={`${key}#${option.value}`}
                  plain
                  label={`${isOn ? '[x]' : '[ ]'} ${option.label}`}
                  onPress={() =>
                    pointer === undefined
                      ? undefined
                      : write(
                          surface,
                          pointer,
                          isOn
                            ? selected.filter(value => value !== option.value)
                            : [...selected, option.value],
                        )
                  }
                />
              )
            })}
          </Box>
        )

      return (
        <Select
          key={key}
          {...(title === '' ? {} : { label: title })}
          options={options}
          {...(selected[0] === undefined ? {} : { value: selected[0] })}
          onSelect={value =>
            pointer === undefined
              ? undefined
              : void write(surface, pointer, [value])
          }
        />
      )
    }
    default:
      return (
        <Text dimColor>
          [{component.component}: {id}]
        </Text>
      )
  }
}

const surfacesOfCall = (
  all: Surfaces,
  e: RenderInput<'ToolUse'>,
): { drawn: Surface[]; updated: string[] } => {
  const own = Object.values(all).filter(
    surface => surface.createdBy === e.props.tool_use_id && surface.isDeleted !== true,
  )
  const input = isObject(e.props.input) ? e.props.input : {}
  const replay = applyMessages({}, input.messages, e.props.tool_use_id)
  const drawn =
    own.length > 0
      ? own
      : Object.values(replay.surfaces).filter(
          surface =>
            surface.createdBy === e.props.tool_use_id &&
            Object.keys(surface.components).length > 0,
        )
  const drawnIds = drawn.map(surface => surface.id)

  return { drawn, updated: replay.touched.filter(id => !drawnIds.includes(id)) }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'render',
      title: 'A2UI card',
      description:
        'Draw an interactive A2UI 1.0 card in the chat (choices, short forms, compact summaries). Presses come back as a new user message with the A2UI action.',
      inputSchema: INPUT_SCHEMA,
      isDeferred: false,
      searchHint: 'a2ui card ui buttons form choice',
    })

    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!e.tools.includes(TOOL)) return composed

    return {
      ...composed,
      sections: [
        ...composed.sections.filter(section => section.id !== 'a2ui:guide'),
        { id: 'a2ui:guide', text: GUIDE, scope: 'session' as const },
      ],
    }
  })

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const all = await read($, surfacesAtom)
    const applied = applyMessages(all, e.messages, e.tool_use_id)
    if (applied.errors.length > 0)
      return {
        deny: `A2UI messages refused, nothing drawn:\n- ${applied.errors.join('\n- ')}`,
      }

    await update(
      $,
      surfacesAtom,
      current => applyMessages(current, e.messages, e.tool_use_id).surfaces,
    )
    const lines = [
      `Drawn: ${applied.touched.join(', ')}.`,
      'The person sees the card. A press comes back as a new user message ending in "A2UI action:" with the JSON.',
      ...applied.notes.map(note => `Note: ${note}`),
    ]

    return { result: lines.join('\n') }
  }).catch(() => ({ deny: 'a2ui: the card could not be drawn.' }))

  on(
    'ui.render',
    { component: 'ToolUse', props: { tool: TOOL } },
    async ($, e, next) => {
      const row = await next(e)
      if (e.props.isRunning || e.props.isErrored || e.props.isInterrupted)
        return row

      const els = $.ui.resolve(e)
      const { Box, Text } = els
      const all = await read($, surfacesAtom)
      const write = (fallback: Surface, pointer: string, value: JsonValue) =>
        update($, surfacesAtom, current =>
          withData(current, fallback, pointer, value),
        )
      const press = async (
        surfaceId: string,
        component: A2uiComponent,
        scope: string,
        label: string,
      ) => {
        const event = eventOf(component)
        if (event === undefined) {
          $.ui.toast('This button has no A2UI event to send.')

          return
        }
        const latest = await read($, surfacesAtom)
        const model = latest[surfaceId]?.dataModel ?? {}
        const userMessage =
          event.userMessage === undefined
            ? undefined
            : resolveText(event.userMessage, model, scope)
        await $.prompt.submit({
          text: actionText({
            surfaceId,
            componentId: component.id,
            name: event.name,
            context: resolveContext(event.context, model, scope),
            ...(userMessage ? { userMessage } : {}),
          }),
          consent: `Pressed "${label.slice(0, 200) || event.name}"`,
        })
      }
      const { drawn, updated } = surfacesOfCall(all, e)
      if (drawn.length === 0 && updated.length === 0) return row

      return (
        <Box
          flexDirection="column"
          gap={1}
          {...(e.surface === 'mobile' ? { borderStyle: 'round' } : {})}
        >
          {row}
          {drawn.map(surface =>
            drawNode({ els, surface, write, press }, 'root', '', 0),
          )}
          {updated.length > 0 && (
            <Text dimColor>Updated: {updated.join(', ')}</Text>
          )}
        </Box>
      )
    },
  )
}
