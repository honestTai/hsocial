const endpoints = {
  forms: 'https://forms.googleapis.com/v1/', meet: 'https://meet.googleapis.com/v2/',
  classroom: 'https://classroom.googleapis.com/v1/', youtube: 'https://www.googleapis.com/youtube/v3/',
}
const page = ['pageSize', 'pageToken']
const videoPage = ['maxResults', 'pageToken']
const routes = {
  forms: {
    get_form: { path: 'forms/:formId', description: 'Get a form and its questions.' },
    list_responses: { path: 'forms/:formId/responses', query: [...page, 'filter'], description: 'List submitted form responses.' },
    create_form: { path: 'forms', required: ['title'], body: ({ title }) => ({ info: { title } }), description: 'Create an empty form.' },
  },
  meet: {
    create_space: { path: 'spaces', body: () => ({}), description: 'Create a new meeting space.' },
    get_space: { path: 'spaces/:spaceId', description: 'Get a meeting space by ID or meeting code.' },
    list_conference_records: { path: 'conferenceRecords', query: [...page,'filter'], description: 'List conference records.' },
    list_transcripts: { path: 'conferenceRecords/:conferenceRecordId/transcripts', query: page, description: 'List transcripts of a conference record.' },
  },
  classroom: {
    list_courses: { path: 'courses', query: [...page,'studentId','teacherId'], description: 'List available courses.' },
    list_coursework: { path: 'courses/:courseId/courseWork', query: page, description: 'List coursework and assignments for a course.' },
  },
  youtube: {
    list_subscriptions: { path: 'subscriptions', defaults: { part: 'snippet', mine: true }, query: videoPage, description: 'List my channel subscriptions.' },
    list_playlists: { path: 'playlists', defaults: { part: 'snippet,contentDetails', mine: true }, query: videoPage, description: 'List my playlists.' },
    list_playlist_items: { path: 'playlistItems', defaults: { part: 'snippet,contentDetails' }, required: ['playlistId'], query: [...videoPage,'playlistId'], description: 'List videos in a playlist.' },
    search_videos: { path: 'search', defaults: { part: 'snippet', type: 'video' }, query: [...videoPage,'q','channelId'], required: ['q'], description: 'Search for videos by keyword.' },
    get_channel: { path: 'channels', defaults: { part: 'snippet,statistics,contentDetails' }, query: ['id'], description: 'Get a channel by ID, or my channel if omitted.' },
  },
}
const badInput = () => Object.assign(new Error('Google 请求参数无效，请核对工具说明'), { code: 'USAGE' })
const numeric = key => key === 'pageSize' || key === 'maxResults'
export function restTools(service) {
  return Object.entries(routes[service]).map(([name, route]) => {
    const required = [...route.path.matchAll(/:(\w+)/g)].map(match => match[1]).concat(route.required || [])
    const fields = new Set([...required, ...route.query || []])
    const properties = Object.fromEntries([...fields].map(key => [key, numeric(key) ? { type: 'integer', minimum: 1, maximum: key === 'maxResults' ? 50 : 100 } : { type: 'string' }]))
    return { name: `${service}.${name}`, description: route.description, annotations: { readOnlyHint: !route.body },
      inputSchema: { type: 'object', required, properties, additionalProperties: false } }
  })
}

export async function callRest(service, tool, args, send) {
  const known = restTools(service).find(entry => entry.name === `${service}.${tool}`)
  if (!known || !args || typeof args !== 'object' || Array.isArray(args)) throw badInput()
  const route = routes[service][tool]
  const schema = known.inputSchema
  if (schema.required.some(key => !Object.hasOwn(args, key))) throw badInput()
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw badInput()
    if (numeric(key) ? !Number.isInteger(value) || value < 1 || value > schema.properties[key].maximum
      : typeof value !== 'string' || !value.trim() || value.length > 4096) throw badInput()
  }
  const path = route.path.replace(/:(\w+)/g, (_, key) => {
    if (!/^[\w-]+$/.test(args[key])) throw badInput()
    return args[key]
  })
  const url = new URL(path, endpoints[service])
  for (const [key, value] of Object.entries(route.defaults || {})) url.searchParams.set(key, value)
  for (const key of route.query || []) if (Object.hasOwn(args, key)) url.searchParams.set(key, args[key])
  if (tool === 'get_channel' && !args.id) url.searchParams.set('mine', 'true')
  const init = route.body ? { method: 'POST', body: JSON.stringify(route.body(args)) } : { method: 'GET' }
  let response = await send(url.href, init, false)
  if (response.status === 401) response = await send(url.href, init, true)
  if (!response.ok) throw Object.assign(new Error(`Google 服务请求失败（${response.status}）`), { code: 'UPSTREAM' })
  return response.json()
}
