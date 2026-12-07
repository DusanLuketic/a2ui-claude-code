export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json }

export type A2uiComponent = {
  [prop: string]: Json
  id: string
  component: string
}

export type Surface = {
  id: string
  catalogId?: string
  components: Record<string, A2uiComponent>
  dataModel: Json
  createdBy?: string
  isDeleted?: boolean
}

export type Surfaces = Record<string, Surface>

export type A2uiMessage = Record<string, Json>

declare module 'claude-code' {
  interface PluginState {
    a2ui: { surfaces: Shaped<Surfaces> }
  }
  interface McpToolInputs {
    mcp__a2ui__render: { messages: A2uiMessage[] }
  }
}
