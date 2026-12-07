import { expect, test } from 'claude-code/testing'

import type { A2uiMessage } from '../types'

const TOOL = 'mcp__a2ui__render'

const planMessages: A2uiMessage[] = [
  { version: '1.0', createSurface: { surfaceId: 'pick_plan' } },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: 'pick_plan',
      components: [
        { id: 'root', component: 'Card', child: 'col' },
        { id: 'col', component: 'Column', children: ['title', 'name', 'buttons'] },
        { id: 'title', component: 'Text', text: 'Which plan?' },
        {
          id: 'name',
          component: 'TextField',
          label: 'Name',
          value: { '@path': '/form/name' },
        },
        { id: 'buttons', component: 'Row', children: ['a'] },
        { id: 'a_label', component: 'Text', text: 'Small' },
        {
          id: 'a',
          component: 'Button',
          child: 'a_label',
          variant: 'primary',
          action: {
            event: {
              name: 'choose_plan',
              context: { plan: 'small', name: { '@path': '/form/name' } },
            },
          },
        },
      ],
    },
  },
  {
    version: '1.0',
    updateDataModel: { surfaceId: 'pick_plan', path: '/form', value: { name: 'Ana' } },
  },
]

const rowOf = (id: string, messages: unknown[]) =>
  ({
    plugin: 'a2ui',
    component: 'ToolUse',
    requestId: id,
    props: {
      tool_use_id: id,
      tool: TOOL,
      input: { messages },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
      output: {},
    },
  }) as const

test('a valid card is stored and drawn under its row', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine row</Text>
  })

  const ran = await $.tool.run({
    tool: TOOL,
    tool_use_id: 'call-1',
    messages: planMessages,
  })
  expect(ran.deny).toBeUndefined()
  expect(typeof ran.result).toBe('string')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...rowOf('call-1', planMessages), surface })
    expect((await ui.find({ type: 'Text', text: /engine row/ }))?.text).toBe(
      'engine row',
    )
    expect((await ui.find({ type: 'Text', text: /Which plan/ }))?.text).toBe(
      'Which plan?',
    )
    expect((await ui.find({ key: 'pick_plan:a' }))?.type).toBe('Button')
    await ui.unmount()
  }
})

test('a press sends the action with bound context resolved', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine row</Text>
  })

  await $.tool.run({ tool: TOOL, tool_use_id: 'call-2', messages: planMessages })
  const ui = await $.ui.mount({ ...rowOf('call-2', planMessages), surface: 'desktop' })

  await ui.input({ key: 'pick_plan:name', text: 'Marko', kind: 'change' })
  await ui.press({ key: 'pick_plan:a' })

  expect(sent).toHaveLength(1)
  const wire = JSON.parse(sent[0]?.split('A2UI action:\n')[1] ?? '{}')
  expect(wire.version).toBe('1.0')
  expect(wire.action).toMatchObject({
    name: 'choose_plan',
    surfaceId: 'pick_plan',
    sourceComponentId: 'a',
    context: { plan: 'small', name: 'Marko' },
  })
  await ui.unmount()
})

test('messages without a root are refused with the reason', async $ => {
  const ran = await $.tool.run({
    tool: TOOL,
    tool_use_id: 'call-3',
    messages: [
      { version: '1.0', createSurface: { surfaceId: 'broken' } },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'broken',
          components: [{ id: 'title', component: 'Text', text: 'Hi' }],
        },
      },
    ],
  })

  expect(ran.deny).toMatch(/no component has id "root"/)
})

test('a list template draws one row per item, and a check box toggles', async ($, on) => {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine row</Text>
  })
  const messages: A2uiMessage[] = [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'todo',
        dataModel: { items: [{ title: 'Milk' }, { title: 'Bread' }], done: false },
        components: [
          { id: 'root', component: 'Column', children: ['list', 'done'] },
          {
            id: 'list',
            component: 'List',
            children: { path: '/items', componentId: 'item' },
          },
          { id: 'item', component: 'Text', text: { '@path': 'title' } },
          {
            id: 'done',
            component: 'CheckBox',
            label: 'All done',
            value: { '@path': '/done' },
          },
          { id: 'pic', component: 'Image', url: 'x' },
        ],
      },
    },
  ]

  const ran = await $.tool.run({ tool: TOOL, tool_use_id: 'call-4', messages })
  expect(ran.deny).toBeUndefined()
  const ui = await $.ui.mount({ ...rowOf('call-4', messages), surface: 'desktop' })

  expect((await ui.findAll({ type: 'Text', text: /^(Milk|Bread)$/ })).map(t => t.text)).toEqual([
    'Milk',
    'Bread',
  ])
  expect((await ui.find({ key: 'todo:done' }))?.text).toBe('[ ] All done')
  await ui.press({ key: 'todo:done' })
  expect((await ui.find({ key: 'todo:done' }))?.text).toBe('[x] All done')
  await ui.unmount()
})
