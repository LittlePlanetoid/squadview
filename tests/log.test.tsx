import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

const agent = (id: string, name: string, status: 'running' | 'idle') => ({
  id, name, description: `task of ${name}`, type: 'general-purpose', status, kind: 'local_agent' as const,
  taskStatus: 'running' as const, label: name, startTime: 0, cwd: '/', tokenCount: 0, tokenSamples: [], hasRow: true,
})
const SPAWN = { tool_use_id: 't', prompt: 'secret prompt', description: 'x', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background: true, fork: false } as const
const report = (agentId: string) => ({ agentId, subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' as const }, status: 'completed' as const, text: 'secret report' })
const PROPS = { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 2 }, view: {} }
const LINE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ (INFO|ERROR) \S+( \S.*)?$/

// a fake session whose process.run hook stands for the shell: it keeps each line squadview appends to the log, or fails
// as a missing or read-only /logs does
const setup = (on: Parameters<TestBody>[1], $: Parameters<TestBody>[0], fail?: 'exit' | 'throw') => {
  mock.clock(on)
  let list: ReturnType<typeof agent>[] = []
  const lines: string[] = []
  on('agent.list', () => ({ value: list }))
  on('agent.spawn', () => ({ model: 'm', agentId: list.at(-1)!.id }))
  on('agent.report', (_, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: {} }))
  on('process.run', (_, e) => {
    if (fail === 'throw') throw new Error('EROFS')
    if (fail) return { value: { exitCode: 1, stdout: '', stderr: 'sh: /logs/squadview.log: No such file or directory' } }
    expect(e.argv.at(-1)).toBe('/logs/squadview.log')
    lines.push(e.argv.at(-2)!)
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  const start = async (id: string, name: string, description?: string) => {
    list = [...list, { ...agent(id, name, 'running'), ...(description === undefined ? {} : { description }) }]; await $.agent.spawn(SPAWN)
  }
  const done = async (id: string) => { list = list.map(a => (a.id === id ? { ...a, status: 'idle' as const } : a)); await $.agent.report(report(id)) }
  const resume = async (id: string) => { list = list.map(a => (a.id === id ? { ...a, status: 'running' as const } : a)); await $.tool.call({ tool: 'Read', file_path: '/a', agentId: id }) }
  const draw = async () => { await (await $.ui.mount({ plugin: 'squadview', surface: 'terminal', component: 'AbovePrompt', props: PROPS })).unmount() }
  const drop = (id: string) => { list = list.filter(a => a.id !== id) }
  const logged = async () => lines
  return { start, done, resume, draw, drop, logged }
}

test('a start and a report each append one line: time, level, event, names, numbers and the task, never the prompt or report', async ($, on) => {
  const { start, done, logged } = setup(on, $)
  await start('d', 'dev-63')
  await done('d')
  const lines = await logged()
  expect(lines.map(l => l.replace(/^\S+ /, ''))).toEqual(['INFO squad run 1', 'INFO start dev-63 run 1: task of dev-63', 'INFO report dev-63 completed run 1 round 1'])
  for (const l of lines) {
    expect(l).toMatch(LINE)
    expect(l).not.toContain('secret')
  }
})

test('a row sent back and resolved is logged once each, however often the block is drawn', async ($, on) => {
  const { start, done, resume, draw, logged } = setup(on, $)
  await start('d', 'dev'); await start('r', 'reviewer')
  await done('d'); await done('r'); await resume('d'); await draw(); await draw()
  await done('d'); await resume('r'); await done('r'); await draw(); await draw()
  expect((await logged()).map(l => l.split(' ').slice(2).join(' ')).filter(l => /^(sendback|resolved)/.test(l))).toEqual(['sendback reviewer run 1', 'resolved reviewer run 1'])
})

test('a finished agent the host no longer lists is still logged by its name', async ($, on) => {
  const { start, done, resume, draw, drop, logged } = setup(on, $)
  await start('d', 'dev'); await start('r', 'reviewer')
  await done('d'); await done('r'); drop('r')
  await resume('d'); await draw()
  expect((await logged()).map(l => l.split(' ').slice(2).join(' ')).filter(l => /^(report reviewer|sendback)/.test(l))).toEqual(['report reviewer completed run 1 round 1', 'sendback reviewer run 1'])
})

for (const [fail, what] of [['exit', 'missing'], ['throw', 'read-only']] as const) {
  test(`a ${what} /logs drops the line and breaks nothing`, async ($, on) => {
    const { start, done, logged } = setup(on, $, fail)
    await start('d', 'dev')
    await done('d')
    expect(await logged()).toEqual([])
  })
}

test('the task in a start line is one line of at most 60 characters; none adds nothing', async ($, on) => {
  const { start, logged } = setup(on, $)
  await start('d', 'dev', `fix the parser\nthen ${'x'.repeat(80)}`)
  await start('r', 'reviewer', '')
  const lines = (await logged()).map(l => l.replace(/^\S+ /, ''))
  expect(lines).toContain(`INFO start dev run 1: fix the parser then ${'x'.repeat(40)}`)
  expect(lines).toContain('INFO start reviewer run 1')
})
