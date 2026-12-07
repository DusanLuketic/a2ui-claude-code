

import type { A2uiComponent, A2uiMessage, Json as JsonValue, Surface, Surfaces } from '../types'

export const SUPPORTED = [
  'Row',
  'Column',
  'List',
  'Card',
  'Divider',
  'Text',
  'Button',
  'TextField',
  'CheckBox',
  'ChoicePicker',
] as const

const KNOWN_ELSEWHERE = [
  'Tabs',
  'Modal',
  'Image',
  'Icon',
  'Video',
  'AudioPlayer',
  'Slider',
  'DateTimeInput',
]

const MESSAGE_KINDS = [
  'createSurface',
  'updateComponents',
  'updateDataModel',
  'deleteSurface',
] as const

type MessageKind = (typeof MESSAGE_KINDS)[number]

const MAX_SURFACES = 50
const MAX_COMPONENTS = 500

export type Applied = {
  surfaces: Surfaces
  touched: string[]
  errors: string[]
  notes: string[]
}

type JsonObject = { [key: string]: JsonValue }

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const unwrap = (
  message: A2uiMessage,
): { kind: MessageKind; body: JsonObject } | undefined => {
  for (const kind of MESSAGE_KINDS) {
    const body = message[kind]
    if (isObject(body)) return { kind, body }
  }

  return undefined
}

const unescapeToken = (token: string) =>
  token.replaceAll('~1', '/').replaceAll('~0', '~')

const tokensOf = (pointer: string) =>
  pointer === '' || pointer === '/'
    ? []
    : pointer.replace(/^\//, '').split('/').map(unescapeToken)

export const pointerGet = (model: JsonValue, pointer: string): JsonValue => {
  let at: JsonValue = model
  for (const token of tokensOf(pointer)) {
    if (Array.isArray(at)) at = at[Number(token)] ?? null
    else if (isObject(at)) at = at[token] ?? null
    else return null
  }

  return at
}

const setIn = (
  at: JsonValue,
  tokens: string[],
  value: JsonValue | undefined,
): JsonValue => {
  const [head, ...rest] = tokens
  if (head === undefined) return value ?? null

  if (Array.isArray(at)) {
    const index = Number(head)
    const copy = [...at]
    if (rest.length === 0 && value === undefined) copy.splice(index, 1)
    else copy[index] = setIn(copy[index] ?? null, rest, value)

    return copy
  }

  const base: JsonObject = isObject(at) ? { ...at } : {}
  if (rest.length === 0 && value === undefined) delete base[head]
  else base[head] = setIn(base[head] ?? null, rest, value)

  return base
}

export const pointerSet = (
  model: JsonValue,
  pointer: string,
  value: JsonValue | undefined,
): JsonValue => {
  const tokens = tokensOf(pointer)
  if (tokens.length === 0) return value ?? {}

  return setIn(model, tokens, value)
}

export const absolutePath = (scope: string, path: string) =>
  path.startsWith('/')
    ? path
    : `${scope.replace(/\/$/, '')}/${path}`.replace(/^([^/])/, '/$1')

const bindingPath = (value: JsonValue): string | undefined => {
  if (!isObject(value)) return undefined
  const path = value['@path'] ?? value.path

  return typeof path === 'string' ? path : undefined
}

export const boundPointer = (value: JsonValue | undefined, scope: string) => {
  if (value === undefined) return undefined
  const path = bindingPath(value)

  return path === undefined ? undefined : absolutePath(scope, path)
}

const formatTemplate = (template: string, model: JsonValue, scope: string) =>
  template.replace(/\$\{([^}]+)\}/g, (_, path: string) =>
    asText(pointerGet(model, absolutePath(scope, path.trim()))),
  )

const asText = (value: JsonValue): string => {
  if (value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)

  return JSON.stringify(value)
}

export const resolveValue = (
  value: JsonValue | undefined,
  model: JsonValue,
  scope: string,
): JsonValue => {
  if (value === undefined) return null
  const pointer = boundPointer(value, scope)
  if (pointer !== undefined) return pointerGet(model, pointer)

  if (isObject(value) && typeof value['@call'] === 'string') {
    const args = isObject(value.args) ? value.args : {}
    if (value['@call'] === 'formatString' && typeof args.value === 'string')
      return formatTemplate(args.value, model, scope)
    if (value['@call'] === '@index' && /\/(\d+)$/.test(scope))
      return (
        Number(/\/(\d+)$/.exec(scope)?.[1]) +
        (typeof args.offset === 'number' ? args.offset : 0)
      )

    return null
  }

  return value
}

export const resolveText = (
  value: JsonValue | undefined,
  model: JsonValue,
  scope: string,
) => asText(resolveValue(value, model, scope))

export const resolveBoolean = (
  value: JsonValue | undefined,
  model: JsonValue,
  scope: string,
) => resolveValue(value, model, scope) === true

export const resolveStringList = (
  value: JsonValue | undefined,
  model: JsonValue,
  scope: string,
) => {
  const resolved = resolveValue(value, model, scope)

  return Array.isArray(resolved)
    ? resolved.filter((item): item is string => typeof item === 'string')
    : []
}

export const resolveContext = (
  context: JsonValue | undefined,
  model: JsonValue,
  scope: string,
): JsonObject => {
  if (!isObject(context)) return {}
  const out: JsonObject = {}
  for (const [name, value] of Object.entries(context))
    out[name] = resolveValue(value, model, scope)

  return out
}

const componentErrors = (component: JsonValue, at: string): string[] => {
  if (!isObject(component)) return [`${at}: a component must be an object`]
  const errors: string[] = []
  if (typeof component.id !== 'string' || component.id === '')
    errors.push(`${at}: "id" must be a non-empty string`)
  if (typeof component.component !== 'string')
    errors.push(`${at}: "component" must name a catalog component`)

  return errors
}

const childIds = (component: A2uiComponent): string[] => {
  const ids: string[] = []
  if (typeof component.child === 'string') ids.push(component.child)
  if (Array.isArray(component.children))
    for (const id of component.children) if (typeof id === 'string') ids.push(id)
  if (
    isObject(component.children) &&
    typeof component.children.componentId === 'string'
  )
    ids.push(component.children.componentId)

  return ids
}

const surfaceProblems = (surface: Surface) => {
  const errors: string[] = []
  const notes: string[] = []
  const { components } = surface
  if (Object.keys(components).length === 0) return { errors, notes }
  if (components.root === undefined)
    errors.push(`surface "${surface.id}": no component has id "root"`)
  for (const component of Object.values(components)) {
    for (const id of childIds(component))
      if (components[id] === undefined)
        errors.push(
          `surface "${surface.id}": component "${component.id}" points to missing child "${id}"`,
        )
    if (!(SUPPORTED as readonly string[]).includes(component.component))
      notes.push(
        KNOWN_ELSEWHERE.includes(component.component)
          ? `"${component.component}" (component "${component.id}") is not drawn yet; it shows as a placeholder`
          : `"${component.component}" (component "${component.id}") is not in the catalog; it shows as a placeholder`,
      )
  }

  return { errors, notes }
}

const emptySurface = (id: string, createdBy: string): Surface => ({
  id,
  components: {},
  dataModel: {},
  createdBy,
})

const applyOne = (
  surfaces: Surfaces,
  kind: MessageKind,
  body: JsonObject,
  at: string,
  createdBy: string,
): { surfaces: Surfaces; id?: string; errors: string[] } => {
  const id = body.surfaceId
  if (typeof id !== 'string' || id === '')
    return { surfaces, errors: [`${at}: "surfaceId" must be a non-empty string`] }

  const current = surfaces[id]
  if (kind === 'deleteSurface') {
    if (current === undefined)
      return { surfaces, errors: [`${at}: surface "${id}" does not exist`] }

    return { surfaces: { ...surfaces, [id]: { ...current, isDeleted: true } }, id, errors: [] }
  }

  if (kind === 'createSurface') {
    const created: Surface = {
      ...emptySurface(id, createdBy),
      ...(typeof body.catalogId === 'string' ? { catalogId: body.catalogId } : {}),
    }
    const withData: Surface = isObject(body.dataModel)
      ? { ...created, dataModel: body.dataModel }
      : created
    const next = { ...surfaces, [id]: withData }
    if (body.components === undefined) return { surfaces: next, id, errors: [] }

    return applyOne(
      next,
      'updateComponents',
      { surfaceId: id, components: body.components },
      at,
      createdBy,
    )
  }

  if (current === undefined || current.isDeleted === true)
    return {
      surfaces,
      errors: [`${at}: surface "${id}" does not exist; send createSurface first`],
    }

  if (kind === 'updateComponents') {
    const list = body.components
    if (!Array.isArray(list) || list.length === 0)
      return { surfaces, errors: [`${at}: "components" must be a non-empty array`] }
    const errors = list.flatMap((component, index) =>
      componentErrors(component, `${at}.components[${index}]`),
    )
    if (errors.length > 0) return { surfaces, errors }
    const components = { ...current.components }
    for (const component of list as A2uiComponent[])
      components[component.id] = component
    if (Object.keys(components).length > MAX_COMPONENTS)
      return {
        surfaces,
        errors: [`${at}: a surface holds at most ${MAX_COMPONENTS} components`],
      }

    return { surfaces: { ...surfaces, [id]: { ...current, components } }, id, errors: [] }
  }

  const path = typeof body.path === 'string' ? body.path : '/'
  const value = 'value' in body ? (body.value ?? undefined) : undefined
  const dataModel = pointerSet(current.dataModel, path, value)

  return { surfaces: { ...surfaces, [id]: { ...current, dataModel } }, id, errors: [] }
}

const keepNewest = (surfaces: Surfaces): Surfaces => {
  const ids = Object.keys(surfaces)
  if (ids.length <= MAX_SURFACES) return surfaces

  return Object.fromEntries(
    ids.slice(-MAX_SURFACES).map(id => [id, surfaces[id] as Surface]),
  )
}

export const applyMessages = (
  start: Surfaces,
  messages: unknown,
  createdBy: string,
): Applied => {
  if (!Array.isArray(messages) || messages.length === 0)
    return {
      surfaces: start,
      touched: [],
      errors: ['"messages" must be a non-empty array of A2UI messages'],
      notes: [],
    }

  let surfaces = start
  const touched: string[] = []
  const errors: string[] = []
  messages.forEach((message: unknown, index) => {
    const at = `messages[${index}]`
    const unwrapped = isObject(message) ? unwrap(message) : undefined
    if (unwrapped === undefined) {
      errors.push(`${at}: expected one of ${MESSAGE_KINDS.join(', ')}`)

      return
    }
    const step = applyOne(surfaces, unwrapped.kind, unwrapped.body, at, createdBy)
    surfaces = step.surfaces
    errors.push(...step.errors)
    if (step.id !== undefined && !touched.includes(step.id)) touched.push(step.id)
  })

  const notes: string[] = []
  for (const id of touched) {
    const surface = surfaces[id]
    if (surface === undefined || surface.isDeleted === true) continue
    const problems = surfaceProblems(surface)
    errors.push(...problems.errors)
    notes.push(...problems.notes)
  }

  return { surfaces: keepNewest(surfaces), touched, errors, notes }
}

export const actionText = (input: {
  surfaceId: string
  componentId: string
  name: string
  context: JsonObject
  userMessage?: string
}) => {
  const action: JsonObject = {
    name: input.name,
    surfaceId: input.surfaceId,
    sourceComponentId: input.componentId,
    timestamp: new Date().toISOString(),
    context: input.context,
    ...(input.userMessage === undefined ? {} : { userMessage: input.userMessage }),
  }
  const wire = JSON.stringify({ version: '1.0', action })
  const lead = input.userMessage ?? `Pressed "${input.name}" on surface "${input.surfaceId}".`

  return `${lead}\n\nA2UI action:\n${wire}`
}
