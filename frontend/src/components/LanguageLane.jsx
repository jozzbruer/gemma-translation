/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import React, { useEffect, useRef } from "react"

// One person's lane: displays the selected language and recording highlight.
// Languages are selected from SettingsOverlay.
export default function LanguageLane({
  laneId,
  laneLabel,
  languages,
  currentIndex,
  isRecording,
  isActivePerson,
  disabled,
  onHoldStart,
  onHoldEnd,
}) {
  const drumRef = useRef(null)
  const keyboardHoldRef = useRef(null)
  const pointerHoldRef = useRef(null)

  // Slide the drum so the current language row is in the viewport.
  // The 24px row height must match .revolver-item in style.css.
  useEffect(() => {
    if (drumRef.current) {
      drumRef.current.style.transform = `translateY(-${currentIndex * 24}px)`
    }
  }, [currentIndex])

  const handlePointerDown = (event) => {
    if (event.button !== 0 || pointerHoldRef.current !== null) return
    event.preventDefault()
    pointerHoldRef.current = event.pointerId
    event.currentTarget.setPointerCapture(event.pointerId)
    onHoldStart()
  }

  const handlePointerUp = (event) => {
    if (pointerHoldRef.current !== event.pointerId) return
    event.preventDefault()
    pointerHoldRef.current = null
    onHoldEnd()
  }

  const handleKeyDown = (event) => {
    if (event.key !== " " && event.key !== "Enter") return
    event.preventDefault()
    if (event.repeat || keyboardHoldRef.current !== null) return
    keyboardHoldRef.current = event.key
    onHoldStart()
  }

  const handleKeyUp = (event) => {
    if (event.key !== keyboardHoldRef.current) return
    event.preventDefault()
    keyboardHoldRef.current = null
    onHoldEnd()
  }

  const handleBlur = () => {
    if (keyboardHoldRef.current !== null) {
      keyboardHoldRef.current = null
      onHoldEnd()
    }
  }

  return (
    <button
      type="button"
      className={`language-lane lane-${laneId === 1 ? "one" : "two"} ${isRecording ? "recording" : ""} ${isActivePerson ? "selected" : ""}`}
      id={`lane-${laneId}`}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={handleBlur}
      aria-pressed={isRecording}
      aria-label={`${isRecording ? "Recording" : "Hold to record"} for Person ${laneLabel}, ${languages[currentIndex].name}`}
      title={isRecording ? "Release to stop recording" : "Hold to record"}
    >
      <div className="lane-header">
        <span className="lane-label">{laneLabel}</span>
      </div>
      <div className="revolver-stage">
        <div className="revolver-viewport">
          <div className="revolver-drum" ref={drumRef}>
            {languages.map((l, i) => (
              <div key={l.code} className="revolver-item">
                {l.name.split(" ")[0].toUpperCase()}
              </div>
            ))}
          </div>
        </div>
      </div>
      <span className="language-name" style={{ display: "none" }}>
        {languages[currentIndex].name}
      </span>
      <div className="corner-brackets"></div>
    </button>
  )
}
