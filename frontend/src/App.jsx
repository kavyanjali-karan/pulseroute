import { useCallback, useEffect, useRef, useState } from 'react'

const API = import.meta.env.VITE_API_URL || `http://${window.location.hostname}:8001`
const PARTYROCK_URL =
  'https://partyrock.aws/u/Kavyanjali/y86JkO8Wn2I4/PulseRoute-Rider-Co-Pilot-Safety-Assistant'

const CORRIDORS = {
  'Bhubaneswar NH-16': { lat: 20.2961, lon: 85.8245 },
  'Delhi NCR Ring Road': { lat: 28.57, lon: 77.24 },
  'Kanpur GT Road': { lat: 26.4499, lon: 80.3319 },
  'Lucknow Gomti Nagar': { lat: 26.85, lon: 81.0 },
}
const NODE_TYPES = [
  'Tea stall', 'Dhaba', 'Bonfire (alav)', 'Pharmacy', 'Delivery hub', 'Fuel station', 'Hospital', 'Police station',
]

const LEVEL_STYLE = {
  LOW: { color: '#16a34a', badge: 'bg-green-100 text-green-800' },
  MODERATE: { color: '#ca8a04', badge: 'bg-yellow-100 text-yellow-800' },
  HIGH: { color: '#ea580c', badge: 'bg-orange-100 text-orange-800' },
  CRITICAL: { color: '#dc2626', badge: 'bg-red-100 text-red-800' },
}
const DISPATCH_ADVICE = {
  LOW: 'Normal dispatch',
  MODERATE: 'Remind riders about warm stops',
  HIGH: 'Shorten shifts, add a slow-zone advisory',
  CRITICAL: 'Consider pausing new orders here',
}

const CONDITION_FIELDS = [
  { key: 'temp_c', label: 'Temperature (°C)' },
  { key: 'visibility_m', label: 'Visibility (m)' },
  { key: 'pm25', label: 'PM2.5 (µg/m³)' },
]
const RIDE_FIELDS = [
  { key: 'speed_kmh', label: 'Your speed (km/h)', step: 5 },
  { key: 'shift_hours', label: 'Hours into shift', step: 0.5 },
]

function getRiderId() {
  try {
    let id = localStorage.getItem('pulseroute-rider-id')
    if (!id) {
      id = 'rider-' + Math.random().toString(36).slice(2, 8)
      localStorage.setItem('pulseroute-rider-id', id)
    }
    return id
  } catch {
    return 'rider-' + Math.random().toString(36).slice(2, 8)
  }
}

async function call(path, options) {
  const response = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  })
  if (!response.ok) {
    let detail = `Request failed (${response.status})`
    try {
      const body = await response.json()
      if (typeof body.detail === 'string') detail = body.detail
    } catch {
      /* keep the default message */
    }
    throw new Error(detail)
  }
  return response.json()
}

function Gauge({ score, level }) {
  const arc = Math.PI * 50
  const color = LEVEL_STYLE[level]?.color ?? '#94a3b8'
  return (
    <svg viewBox="0 0 120 72" className="mx-auto w-64" role="img" aria-label={`Fatigue score ${score} out of 100, ${level}`}>
      <path d="M10 62 A50 50 0 0 1 110 62" fill="none" stroke="#e2e8f0" strokeWidth="12" strokeLinecap="round" />
      <path
        d="M10 62 A50 50 0 0 1 110 62"
        fill="none"
        stroke={color}
        strokeWidth="12"
        strokeLinecap="round"
        strokeDasharray={arc}
        strokeDashoffset={arc * (1 - score / 100)}
        style={{ transition: 'stroke-dashoffset 0.6s ease, stroke 0.3s' }}
      />
      <text x="60" y="52" textAnchor="middle" fontSize="26" fontWeight="700" fill="#0f172a">{score}</text>
      <text x="60" y="66" textAnchor="middle" fontSize="8" fill="#64748b">out of 100</text>
    </svg>
  )
}

function Banner({ tone = 'red', children }) {
  const tones = {
    red: 'border-red-300 bg-red-50 text-red-800',
    amber: 'border-amber-300 bg-amber-50 text-amber-900',
    blue: 'border-sky-300 bg-sky-50 text-sky-900',
  }
  return (
    <div role={tone === 'red' ? 'alert' : 'status'} className={`rounded-lg border p-3 text-sm ${tones[tone]}`}>
      {children}
    </div>
  )
}

function NodeCard({ node, onVerify, busy }) {
  const tone = node.confidence >= 70 ? 'bg-green-500' : node.confidence >= 40 ? 'bg-yellow-500' : 'bg-red-500'
  const fromOsm = node.source === 'osm'
  const checked =
    node.minutes_since_rider_check == null ? 'No rider has checked yet' : `Rider checked ${node.minutes_since_rider_check} min ago`
  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-semibold">{node.name}</p>
          <p className="text-sm text-slate-600">
            {node.type} · {node.distance_km} km away
          </p>
        </div>
        <span className="text-lg font-bold" title="Confidence that it is open and warm right now">{node.confidence}%</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full ${tone}`} style={{ width: `${node.confidence}%`, transition: 'width 0.5s' }} />
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
        <span className={`rounded px-1.5 py-0.5 font-medium ${fromOsm ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-900'}`}>
          {fromOsm ? 'OpenStreetMap listing' : 'Pinned by a rider'}
        </span>
        <span>{node.note}</span>
        {node.hours && <span>Hours: {node.hours}</span>}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        {checked}
        {!fromOsm && ` · disappears in ${node.minutes_to_expiry} min unless re-verified`}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <a
          href={`https://www.google.com/maps/dir/?api=1&destination=${node.lat},${node.lon}`}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg border border-slate-300 px-3 py-2 text-center text-sm font-medium hover:bg-slate-50"
        >
          Directions
        </a>
        <button
          onClick={() => onVerify(node.node_id)}
          disabled={busy}
          className="rounded-lg bg-sky-700 px-3 py-2 text-sm font-medium text-white hover:bg-sky-800 disabled:opacity-50"
        >
          I&apos;m here, it&apos;s open
        </button>
      </div>
    </li>
  )
}

function RiderView({ riderId }) {
  const first = CORRIDORS['Bhubaneswar NH-16']
  const [place, setPlace] = useState({ kind: 'corridor', label: 'Bhubaneswar NH-16', ...first })
  const [values, setValues] = useState({ temp_c: 15, visibility_m: 2000, pm25: 100, speed_kmh: 30, shift_hours: 4 })
  const [mode, setMode] = useState('manual') // live | manual | whatif
  const [live, setLive] = useState({ status: 'loading' })
  const [presets, setPresets] = useState([])
  const [result, setResult] = useState(null)
  const [nodeData, setNodeData] = useState({ import_status: 'ok', nodes: [] })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [share, setShare] = useState(true)
  const [pin, setPin] = useState({ name: '', type: NODE_TYPES[0], lat: String(first.lat), lon: String(first.lon) })
  const valuesRef = useRef(values)
  useEffect(() => {
    valuesRef.current = values
  })

  const assess = useCallback(
    async (vals, shareIt) => {
      setBusy(true)
      try {
        const city = place.kind === 'corridor' ? place.label : 'Other location'
        const body = { ...vals, city, rider_id: riderId, share_with_fleet: shareIt }
        setResult(await call('/api/risk', { method: 'POST', body: JSON.stringify(body) }))
        setError('')
      } catch (e) {
        setError(e.message)
      } finally {
        setBusy(false)
      }
    },
    [place, riderId],
  )

  const loadLive = useCallback(async () => {
    setLive({ status: 'loading' })
    try {
      const d = await call(`/api/conditions?lat=${place.lat}&lon=${place.lon}`)
      const cur = valuesRef.current
      const missing = []
      const next = { ...cur }
      if (d.temp_c == null) missing.push('temperature')
      else next.temp_c = d.temp_c
      if (d.visibility_m == null) missing.push('visibility')
      else next.visibility_m = Math.min(Math.round(d.visibility_m), 10000)
      if (d.pm25 == null) missing.push('PM2.5')
      else next.pm25 = Math.round(d.pm25)
      setValues(next)
      setLive({ status: 'ok', data: d, missing })
      setMode(missing.length ? 'manual' : 'live')
      await assess(next, false)
    } catch (e) {
      setLive({ status: 'error', message: e.message })
      setMode('manual')
    }
  }, [place, assess])

  useEffect(() => {
    loadLive()
  }, [loadLive])

  useEffect(() => {
    call('/api/presets').then(setPresets).catch(() => {})
  }, [])

  const [nodeTick, setNodeTick] = useState(0)
  const refreshNodes = () => setNodeTick((t) => t + 1)

  useEffect(() => {
    let cancelled = false
    let timer
    async function tick() {
      let wait = 30000
      try {
        const data = await call(`/api/nodes?lat=${place.lat}&lon=${place.lon}&radius_km=5`)
        if (cancelled) return
        setNodeData(data)
        setError('')
        if (data.import_status === 'loading') wait = 4000
      } catch (e) {
        if (cancelled) return
        setError(`Cannot reach the PulseRoute API at ${API}. Is uvicorn running on port 8001? (${e.message})`)
      }
      timer = setTimeout(tick, wait)
    }
    tick()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [place, nodeTick])

  function moveTo(next) {
    setPlace(next)
    setPin((p) => ({ ...p, lat: String(next.lat), lon: String(next.lon) }))
  }

  function chooseCorridor(name) {
    moveTo({ kind: 'corridor', label: name, ...CORRIDORS[name] })
  }

  function locateMe(forPin = false) {
    if (!navigator.geolocation) {
      setError('This browser cannot share your location. Pick a corridor instead.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(5))
        const lon = Number(pos.coords.longitude.toFixed(5))
        if (forPin) setPin((p) => ({ ...p, lat: String(lat), lon: String(lon) }))
        else moveTo({ kind: 'gps', label: 'My location', lat, lon })
      },
      () => setError('Location permission was denied. Pick a corridor or type the coordinates.'),
      { enableHighAccuracy: true, timeout: 15000 },
    )
  }

  function setValue(key, raw, isCondition) {
    setValues((v) => ({ ...v, [key]: raw === '' ? '' : Number(raw) }))
    if (isCondition) setMode('manual')
  }

  function applyPreset(p) {
    const next = {
      temp_c: p.temp_c, visibility_m: p.visibility_m, pm25: p.pm25, speed_kmh: p.speed_kmh, shift_hours: p.shift_hours,
    }
    setValues(next)
    setMode('whatif')
    assess(next, false)
  }

  async function verify(id) {
    setBusy(true)
    try {
      await call(`/api/nodes/${id}/verify?lat=${place.lat}&lon=${place.lon}`, { method: 'POST' })
      refreshNodes()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function pinNode(event) {
    event.preventDefault()
    setBusy(true)
    try {
      await call('/api/nodes', {
        method: 'POST',
        body: JSON.stringify({ name: pin.name.trim(), type: pin.type, lat: Number(pin.lat), lon: Number(pin.lon) }),
      })
      setPin((p) => ({ ...p, name: '' }))
      refreshNodes()
      setError('')
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const style = result ? LEVEL_STYLE[result.level] : null
  const allFilled = Object.values(values).every((v) => v !== '')
  const observed = live.data?.observed_at ? live.data.observed_at.replace('T', ' ') + ' IST' : ''

  return (
    <div className="space-y-6">
      {error && <Banner>{error}</Banner>}

      <section className="rounded-2xl bg-white p-4 shadow-sm" aria-labelledby="where">
        <h2 id="where" className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">Where are you riding?</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          <button
            onClick={() => locateMe(false)}
            className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-700"
          >
            Use my GPS location
          </button>
          <select
            aria-label="Corridor"
            value={place.kind === 'corridor' ? place.label : ''}
            onChange={(e) => chooseCorridor(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white p-2 text-sm"
          >
            {place.kind !== 'corridor' && <option value="">Using my GPS location</option>}
            {Object.keys(CORRIDORS).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          {place.label} · {place.lat}, {place.lon}. Your position is never stored.
        </p>
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm" aria-labelledby="inputs">
        <h2 id="inputs" className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">Conditions</h2>
        {live.status === 'loading' && <Banner tone="blue">Fetching live conditions…</Banner>}
        {live.status === 'error' && (
          <Banner tone="amber">Live weather is unavailable ({live.message}). Enter the conditions yourself.</Banner>
        )}
        {mode === 'live' && (
          <Banner tone="blue">
            Live for this spot, observed {observed}. These are model estimates, so change any number if you can see
            something different (thick fog, for example).
          </Banner>
        )}
        {live.status === 'ok' && live.missing.length > 0 && (
          <Banner tone="amber">Live {live.missing.join(' and ')} not available here. Please enter it.</Banner>
        )}
        {mode === 'whatif' && (
          <Banner tone="amber">
            What-if scenario: these numbers are <strong>not live</strong>, and this check is not shared with the fleet.{' '}
            <button className="font-semibold underline" onClick={loadLive}>Back to live conditions</button>
          </Banner>
        )}
        {mode === 'manual' && live.status === 'ok' && live.missing.length === 0 && (
          <Banner tone="blue">
            You changed the numbers. <button className="font-semibold underline" onClick={loadLive}>Reset to live</button>
          </Banner>
        )}
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {CONDITION_FIELDS.map((f) => (
            <label key={f.key} className="block text-sm font-medium">
              {f.label}
              <input
                type="number"
                inputMode="decimal"
                step="any"
                value={values[f.key]}
                onChange={(e) => setValue(f.key, e.target.value, true)}
                className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
              />
            </label>
          ))}
          {RIDE_FIELDS.map((f) => (
            <label key={f.key} className="block text-sm font-medium">
              {f.label}
              <input
                type="number"
                inputMode="decimal"
                step={f.step}
                value={values[f.key]}
                onChange={(e) => setValue(f.key, e.target.value, false)}
                className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
              />
            </label>
          ))}
        </div>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} className="mt-1" />
          <span>Share this check-in with the Fleet view (only the corridor and numbers, never your GPS)</span>
        </label>
        <button
          onClick={() => assess(values, share && mode !== 'whatif')}
          disabled={busy || !allFilled}
          className="mt-3 w-full rounded-lg bg-slate-900 px-4 py-3 font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
        >
          Check my risk
        </button>
      </section>

      {result && (
        <section className="rounded-2xl bg-white p-4 shadow-sm" aria-live="polite">
          <Gauge score={result.score} level={result.level} />
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2 text-center">
            <span className={`rounded-full px-3 py-1 text-sm font-bold ${style.badge}`}>{result.level}</span>
            <span className="text-sm text-slate-700">
              About <strong>{result.safe_minutes} min</strong> of safe riding left · wind chill{' '}
              <strong>{result.wind_chill_c} °C</strong>
            </span>
          </div>
          <div className="mt-3 grid grid-cols-4 gap-2 text-center text-xs text-slate-600">
            {Object.entries(result.points).map(([name, value]) => (
              <div key={name} className="rounded-lg bg-slate-100 p-2">
                <div className="text-base font-semibold text-slate-900">{value}</div>
                {name}
              </div>
            ))}
          </div>
          <h3 className="mt-4 font-semibold">Safety and recovery brief</h3>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm">
            {result.brief.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500">
            A simple project heuristic, not a medical or road-safety standard. In an emergency call 112.
          </p>
        </section>
      )}

      <section aria-labelledby="warm">
        <h2 id="warm" className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Warm stops within 5 km · {place.label}
        </h2>
        {nodeData.import_status === 'loading' && (
          <div className="mb-3">
            <Banner tone="blue">Looking up places near you on OpenStreetMap…</Banner>
          </div>
        )}
        {nodeData.import_status.startsWith('unavailable') && (
          <div className="mb-3">
            <Banner tone="amber">
              OpenStreetMap is not responding right now ({nodeData.import_status}). Showing rider reports only; the app
              will retry in a couple of minutes.
            </Banner>
          </div>
        )}
        {nodeData.nodes.length === 0 ? (
          <p className="rounded-xl bg-white p-4 text-sm text-slate-600 shadow-sm">
            Nothing listed as open at night near here yet. Pin a warm stop below to help the next rider.
          </p>
        ) : (
          <ul className="space-y-3">
            {nodeData.nodes.map((n) => (
              <NodeCard key={n.node_id} node={n} onVerify={verify} busy={busy} />
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-slate-500">
          Listings come from OpenStreetMap and may be out of date. Confidence rises when riders confirm a stop and
          fades over about an hour unless someone confirms it again.
        </p>
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm" aria-labelledby="pin">
        <h2 id="pin" className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Pin a warm stop you found (lasts 2 hours)
        </h2>
        <p className="mb-3 text-xs text-slate-500">
          Stand at the place and press GPS, or paste coordinates from a map. Only pin real places.
        </p>
        <form onSubmit={pinNode} className="grid gap-3">
          <label className="block text-sm font-medium">
            Name
            <input
              required
              minLength={2}
              maxLength={60}
              value={pin.name}
              onChange={(e) => setPin({ ...pin, name: e.target.value })}
              className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
            />
          </label>
          <label className="block text-sm font-medium">
            Type
            <select
              value={pin.type}
              onChange={(e) => setPin({ ...pin, type: e.target.value })}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2"
            >
              {NODE_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm font-medium">
              Latitude
              <input
                required
                type="number"
                step="any"
                value={pin.lat}
                onChange={(e) => setPin({ ...pin, lat: e.target.value })}
                className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
              />
            </label>
            <label className="block text-sm font-medium">
              Longitude
              <input
                required
                type="number"
                step="any"
                value={pin.lon}
                onChange={(e) => setPin({ ...pin, lon: e.target.value })}
                className="mt-1 block w-full rounded-lg border border-slate-300 p-2"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => locateMe(true)}
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50"
            >
              Fill with my GPS
            </button>
            <button
              type="submit"
              disabled={busy}
              className="flex-1 rounded-lg bg-sky-700 px-3 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              Pin warm stop
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl bg-white p-4 shadow-sm" aria-labelledby="whatif">
        <h2 id="whatif" className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-500">
          What-if scenarios (for testing, not live data)
        </h2>
        <p className="mb-3 text-xs text-slate-500">See how the score reacts to a harsh night, even when today is mild.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {presets.map((p) => (
            <button
              key={p.name}
              onClick={() => applyPreset(p)}
              disabled={busy}
              className="rounded-xl border border-slate-200 px-3 py-3 text-left text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
            >
              {p.name}
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

function StatTile({ label, value, tone = 'text-slate-900' }) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-3xl font-bold ${tone}`}>{value}</p>
    </div>
  )
}

function LevelBadge({ level }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${LEVEL_STYLE[level].badge}`}>{level}</span>
}

function FleetView() {
  const [fleet, setFleet] = useState(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      setFleet(await call('/api/fleet'))
      setError('')
    } catch (e) {
      setError(`Cannot reach the PulseRoute API at ${API}. (${e.message})`)
    }
  }, [])

  useEffect(() => {
    refresh()
    const timer = setInterval(refresh, 30000)
    return () => clearInterval(timer)
  }, [refresh])

  return (
    <div className="space-y-6">
      {error && <Banner>{error}</Banner>}
      <div className="grid grid-cols-2 gap-3">
        <StatTile label="Corridors at high risk now" value={fleet?.corridors_at_high_risk ?? '–'} tone="text-red-600" />
        <StatTile label="Rider check-ins (last 2 h)" value={fleet?.checkins ?? '–'} />
        <StatTile label="High-risk check-ins" value={fleet?.high_risk_checkins ?? '–'} tone="text-orange-600" />
        <StatTile label="Rider-verified warm stops" value={fleet?.rider_verified_nodes ?? '–'} tone="text-sky-700" />
      </div>

      <section className="rounded-2xl bg-white shadow-sm" aria-labelledby="corr">
        <h2 id="corr" className="px-4 pt-4 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Live corridor conditions
        </h2>
        <p className="px-4 pt-1 text-xs text-slate-500">
          Real current weather for each corridor, scored for a reference ride ({fleet?.reference_ride ?? '…'}). Updates
          about every 10 minutes.
        </p>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full min-w-[22rem] text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-2 py-2">Corridor</th>
                <th className="px-2 py-2">Temp</th>
                <th className="hidden px-2 py-2 sm:table-cell">Visibility</th>
                <th className="px-2 py-2">Risk</th>
                <th className="hidden px-2 py-2 sm:table-cell">Suggested action</th>
              </tr>
            </thead>
            <tbody>
              {(fleet?.corridors ?? []).map((c) => (
                <tr key={c.city} className="border-t border-slate-100">
                  <td className="px-2 py-2 font-medium">{c.city}</td>
                  {c.available ? (
                    <>
                      <td className="px-2 py-2">{c.temp_c} °C</td>
                      <td className="hidden px-2 py-2 sm:table-cell">{Math.round(c.visibility_m)} m</td>
                      <td className="px-2 py-2">
                        <span className="mr-1 font-semibold">{c.score}</span>
                        <LevelBadge level={c.level} />
                      </td>
                      <td className="hidden px-2 py-2 sm:table-cell">{DISPATCH_ADVICE[c.level]}</td>
                    </>
                  ) : (
                    <td colSpan={4} className="px-2 py-2 text-slate-500">Live data unavailable right now</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-x-auto rounded-2xl bg-white shadow-sm" aria-labelledby="telemetry">
        <h2 id="telemetry" className="px-4 pt-4 text-sm font-semibold uppercase tracking-wide text-slate-500">
          Rider check-ins
        </h2>
        <table className="mt-2 w-full min-w-[20rem] text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
            <tr>
              <th className="px-2 py-2">Rider</th>
              <th className="px-2 py-2">Corridor</th>
              <th className="px-2 py-2">Score</th>
              <th className="px-2 py-2">Level</th>
            </tr>
          </thead>
          <tbody>
            {(fleet?.telemetry ?? []).length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                  No check-ins yet. A rider appears here when they press &ldquo;Check my risk&rdquo; with sharing on.
                </td>
              </tr>
            )}
            {(fleet?.telemetry ?? []).map((r) => (
              <tr key={r.rider_id} className="border-t border-slate-100">
                <td className="px-2 py-2 font-medium">
                  {r.rider_id}
                  <span className="block text-xs font-normal text-slate-500">{r.minutes_ago} min ago</span>
                </td>
                <td className="px-2 py-2">{r.city}</td>
                <td className="px-2 py-2 font-semibold">{r.score}</td>
                <td className="px-2 py-2"><LevelBadge level={r.level} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="text-xs text-slate-500">
        Check-ins hold only a random rider code, the corridor and the conditions. They expire after 2 hours (DynamoDB TTL).
      </p>
    </div>
  )
}

export default function App() {
  const [tab, setTab] = useState('rider')
  const [riderId] = useState(getRiderId)
  const tabs = [
    ['rider', 'Rider Co-Pilot'],
    ['fleet', 'Fleet Control Tower'],
  ]
  return (
    <div className="mx-auto min-h-screen max-w-3xl px-4 pb-10">
      <header className="py-5">
        <h1 className="text-2xl font-bold">PulseRoute</h1>
        <p className="text-sm text-slate-600">Winter thermal safety and warm-stop grid for last-mile riders</p>
        <a href={PARTYROCK_URL} target="_blank" rel="noreferrer" className="mt-1 inline-block text-sm text-sky-700 underline">
          Open the live AWS PartyRock co-pilot
        </a>
      </header>
      <div role="tablist" className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-slate-200 p-1">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`rounded-lg px-3 py-2 text-sm font-semibold ${
              tab === id ? 'bg-white text-slate-900 shadow' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <main role="tabpanel">{tab === 'rider' ? <RiderView riderId={riderId} /> : <FleetView />}</main>
      <footer className="mt-8 space-y-1 text-xs text-slate-500">
        <p>
          Weather and air quality: <a className="underline" href="https://open-meteo.com/">Open-Meteo.com</a> (CC BY 4.0),
          modelled data including the Copernicus Atmosphere Monitoring Service (CAMS). Places: ©{' '}
          <a className="underline" href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> (ODbL).
        </p>
        <p>Awareness tool only. It is not medical or road-safety advice. In an emergency call 112.</p>
      </footer>
    </div>
  )
}
