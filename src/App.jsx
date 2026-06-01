import { useRef, useState, useEffect, useCallback } from 'react'
import jsQR from 'jsqr'
import './App.css'

function tryDecode(imageData) {
  const { data, width, height } = imageData

  let code = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })
  if (code) return code

  // Pass 2: boost contrast to recover low-contrast / faded codes
  const boosted = new Uint8ClampedArray(data)
  const k = 2.5
  for (let i = 0; i < boosted.length; i += 4) {
    boosted[i]   = Math.min(255, Math.max(0, k * (boosted[i]   - 128) + 128))
    boosted[i+1] = Math.min(255, Math.max(0, k * (boosted[i+1] - 128) + 128))
    boosted[i+2] = Math.min(255, Math.max(0, k * (boosted[i+2] - 128) + 128))
  }
  code = jsQR(boosted, width, height, { inversionAttempts: 'attemptBoth' })
  if (code) return code

  // Pass 3: binarize to recover blurry / noisy codes
  const binary = new Uint8ClampedArray(data)
  for (let i = 0; i < binary.length; i += 4) {
    const v = (0.299 * binary[i] + 0.587 * binary[i+1] + 0.114 * binary[i+2]) > 128 ? 255 : 0
    binary[i] = binary[i+1] = binary[i+2] = v
  }
  code = jsQR(binary, width, height, { inversionAttempts: 'attemptBoth' })
  return code || null
}

export default function App() {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const scanIntervalRef = useRef(null)
  const lastSuccessTimeRef = useRef(0)
  const scansRef = useRef([])

  const [cameraActive, setCameraActive] = useState(false)
  const [cameraError, setCameraError] = useState(null)
  const [scans, setScans] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('qr_scans') || '[]')
    } catch {
      return []
    }
  })
  const [lastResult, setLastResult] = useState(null)
  const [capturing, setCapturing] = useState(false)
  const [facingMode, setFacingMode] = useState('environment')
  const [autoScan, setAutoScan] = useState(false)
  const [scanFlash, setScanFlash] = useState(false)

  useEffect(() => { scansRef.current = scans }, [scans])

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop())
      streamRef.current = null
    }
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraActive(false)
    setAutoScan(false)
  }, [])

  const startCamera = useCallback(async (mode = facingMode) => {
    stopCamera()
    setCameraError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: mode, width: { ideal: 1280 }, height: { ideal: 720 } },
      })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play()
      }
      setCameraActive(true)
    } catch (err) {
      setCameraError(err.name === 'NotAllowedError'
        ? 'Camera permission denied. Please allow camera access and try again.'
        : `Camera error: ${err.message}`)
    }
  }, [facingMode, stopCamera])

  useEffect(() => () => stopCamera(), [stopCamera])

  const toggleFacing = useCallback(async () => {
    const next = facingMode === 'environment' ? 'user' : 'environment'
    setFacingMode(next)
    if (cameraActive) await startCamera(next)
  }, [facingMode, cameraActive, startCamera])

  const grabFrame = useCallback(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas) return null
    if (video.readyState < video.HAVE_ENOUGH_DATA) return null
    if (!video.videoWidth || !video.videoHeight) return null
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    ctx.drawImage(video, 0, 0)
    return ctx.getImageData(0, 0, canvas.width, canvas.height)
  }, [])

  const handleDetected = useCallback((codeData) => {
    const isDuplicate = scansRef.current.some(s => s.data === codeData)
    if (isDuplicate) {
      setLastResult({ type: 'duplicate', text: codeData })
      return
    }
    const entry = { id: Date.now(), timestamp: new Date().toISOString(), data: codeData }
    const updated = [entry, ...scansRef.current]
    localStorage.setItem('qr_scans', JSON.stringify(updated))
    setScans(updated)
    setLastResult({ type: 'success', text: codeData })
    navigator.vibrate?.(80)
    setScanFlash(true)
  }, [])

  const doScanFrame = useCallback(() => {
    const now = Date.now()
    if (now - lastSuccessTimeRef.current < 2000) return
    const imageData = grabFrame()
    if (!imageData) return
    const code = tryDecode(imageData)
    if (!code) return
    lastSuccessTimeRef.current = now
    handleDetected(code.data)
  }, [grabFrame, handleDetected])

  useEffect(() => {
    if (autoScan && cameraActive) {
      scanIntervalRef.current = setInterval(doScanFrame, 300)
    } else {
      clearInterval(scanIntervalRef.current)
      scanIntervalRef.current = null
    }
    return () => clearInterval(scanIntervalRef.current)
  }, [autoScan, cameraActive, doScanFrame])

  const capture = useCallback(async () => {
    if (!videoRef.current || !canvasRef.current || capturing) return
    setCapturing(true)
    setLastResult(null)
    const imageData = grabFrame()
    if (!imageData) {
      setLastResult({ type: 'error', text: 'Video not ready. Wait a moment and try again.' })
      setCapturing(false)
      return
    }
    const code = tryDecode(imageData)
    if (code) {
      handleDetected(code.data)
    } else {
      setLastResult({ type: 'error', text: 'No QR code detected. Reposition and try again.' })
    }
    setCapturing(false)
  }, [capturing, grabFrame, handleDetected])

  const toggleAutoScan = useCallback(() => {
    setAutoScan(prev => {
      if (!prev) setLastResult(null)
      return !prev
    })
  }, [])

  const downloadJSON = useCallback(() => {
    const blob = new Blob([JSON.stringify(scans, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `qr_scans_${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }, [scans])

  const clearScans = useCallback(() => {
    setScans([])
    localStorage.removeItem('qr_scans')
    setLastResult(null)
  }, [])

  return (
    <div className="app">
      <header className="header">
        <div className="header-logo">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="7" height="7" rx="1" />
            <rect x="14" y="3" width="7" height="7" rx="1" />
            <rect x="3" y="14" width="7" height="7" rx="1" />
            <rect x="5" y="5" width="3" height="3" fill="currentColor" stroke="none" />
            <rect x="16" y="5" width="3" height="3" fill="currentColor" stroke="none" />
            <rect x="5" y="16" width="3" height="3" fill="currentColor" stroke="none" />
            <path d="M14 14h3v3h-3zM17 17h3v3h-3zM14 20h3" />
          </svg>
        </div>
        <div className="header-text">
          <span className="header-title">QR Scanner</span>
          <span className="header-sub">Code Management System</span>
        </div>
        <div className={`status-indicator ${cameraActive ? 'active' : ''}`}>
          <span className="status-dot" />
          <span>{cameraActive ? 'Live' : 'Idle'}</span>
        </div>
      </header>

      <main className="main">
        <section className="panel">
          <div className="panel-header">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
              <circle cx="12" cy="13" r="4" />
            </svg>
            <span>Camera Feed</span>
          </div>

          <div className="viewfinder">
            <video
              ref={videoRef}
              className={`video ${cameraActive ? 'visible' : ''}`}
              playsInline
              muted
              autoPlay
            />
            {!cameraActive && !cameraError && (
              <div className="placeholder">
                <svg className="camera-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                <p>Activate camera to begin scanning</p>
              </div>
            )}
            {cameraError && (
              <div className="placeholder error">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                <p>{cameraError}</p>
              </div>
            )}
            {cameraActive && (
              <div className="scan-overlay">
                <div className="scan-frame" />
              </div>
            )}
            {scanFlash && (
              <div
                className="viewfinder-flash"
                onAnimationEnd={() => setScanFlash(false)}
              />
            )}
          </div>

          {lastResult && (
            <div className={`alert ${
              lastResult.type === 'success' ? 'alert-success'
              : lastResult.type === 'duplicate' ? 'alert-warning'
              : 'alert-error'
            }`}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                {lastResult.type === 'success' && <polyline points="20 6 9 17 4 12" />}
                {lastResult.type === 'duplicate' && (
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01" />
                )}
                {lastResult.type === 'error' && (
                  <>
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </>
                )}
              </svg>
              <span>
                {lastResult.type === 'success' && <>QR code captured: <strong>{lastResult.text}</strong></>}
                {lastResult.type === 'duplicate' && <>Already scanned: <strong>{lastResult.text}</strong></>}
                {lastResult.type === 'error' && <strong>{lastResult.text}</strong>}
              </span>
            </div>
          )}

          <div className="controls">
            {!cameraActive ? (
              <button className="btn btn-primary" onClick={() => startCamera()}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
                Activate Camera
              </button>
            ) : (
              <div className="active-controls">
                <button className="btn btn-ghost" onClick={toggleFacing} title="Switch camera">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M1 4v6h6" />
                    <path d="M23 20v-6h-6" />
                    <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4-4.64 4.36A9 9 0 0 1 3.51 15" />
                  </svg>
                  Switch
                </button>

                {autoScan ? (
                  <div className="auto-indicator">
                    <span className="auto-dot" />
                    Auto Scanning
                  </div>
                ) : (
                  <button
                    className={`btn btn-primary btn-capture ${capturing ? 'loading' : ''}`}
                    onClick={capture}
                    disabled={capturing}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <circle cx="12" cy="12" r="3" fill="currentColor" />
                      <path d="M22 12h-4M6 12H2M12 6V2M12 22v-4" />
                      <path d="M19.07 4.93l-2.83 2.83M7.76 16.24l-2.83 2.83M19.07 19.07l-2.83-2.83M7.76 7.76L4.93 4.93" />
                    </svg>
                    {capturing ? 'Scanning...' : 'Capture & Scan'}
                  </button>
                )}

                <button
                  className={`btn btn-sm ${autoScan ? 'btn-auto-on' : 'btn-ghost'}`}
                  onClick={toggleAutoScan}
                  title={autoScan ? 'Switch to manual scan' : 'Enable continuous auto-scan'}
                >
                  {autoScan ? 'Manual' : 'Auto'}
                </button>

                <button className="btn btn-ghost btn-danger" onClick={stopCamera} title="Stop camera">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="3" width="18" height="18" rx="2" />
                  </svg>
                  Stop
                </button>
              </div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="8" y1="6" x2="21" y2="6" />
              <line x1="8" y1="12" x2="21" y2="12" />
              <line x1="8" y1="18" x2="21" y2="18" />
              <line x1="3" y1="6" x2="3.01" y2="6" />
              <line x1="3" y1="12" x2="3.01" y2="12" />
              <line x1="3" y1="18" x2="3.01" y2="18" />
            </svg>
            <span>Scan Log</span>
            <span className="badge">{scans.length}</span>
            {scans.length > 0 && (
              <div className="panel-actions">
                <button className="btn btn-outline btn-sm" onClick={downloadJSON}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                  Export JSON
                </button>
                <button className="btn btn-outline btn-sm btn-danger" onClick={clearScans}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <polyline points="3 6 5 6 21 6" />
                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  </svg>
                  Clear All
                </button>
              </div>
            )}
          </div>

          {scans.length === 0 ? (
            <div className="empty-state">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
              </svg>
              <p>No records found</p>
              <small>Scanned QR codes will appear here</small>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="scan-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Data</th>
                    <th>Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {scans.map((scan, i) => (
                    <tr key={scan.id}>
                      <td className="row-num">{scans.length - i}</td>
                      <td className="row-data">{scan.data}</td>
                      <td className="row-time">{new Date(scan.timestamp).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      <footer className="footer">
        QR Code Management System &mdash; All data stored locally
      </footer>

      <canvas ref={canvasRef} style={{ display: 'none' }} />
    </div>
  )
}
