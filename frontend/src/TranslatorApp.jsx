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

import React, { useState, useEffect, useRef, useCallback } from "react"
import LanguageLane from "./components/LanguageLane"
import ResponseDrawer from "./components/ResponseDrawer"
import Visualizer from "./components/Visualizer"
import { useAudioRecorder } from "./hooks/useAudioRecorder"
import {
  transcribeAudio,
  translateText,
  splitTextIntoSpeechChunks,
} from "./utils/api"
import { playBlip } from "./utils/audio-blip"
import { AVAILABLE_LANGUAGES } from "./constants/languages"

// Core orchestrator for the two-person kiosk translator.
// Flow: hold a lane button or keyboard key → record mic → POST /api/stt
// (Moonshine) → LLM translation via /proxy → /api/tts playback.

function TranslatorApp({ config, language1, language2 }) {
  // UI State
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [activePerson, setActivePerson] = useState(1)

  // Translation State
  const [transcriptionData, setTranscriptionData] = useState({
    source: "",
    text: "— listening —",
  })
  const [translationData, setTranslationData] = useState({
    target: "",
    text: "— waiting —",
  })
  const [metaText, setMetaText] = useState("")

  // Currently-playing TTS audio element (chunked playback chain)
  const onlineAudioPlayerRef = useRef(null)
  const recordingHoldRef = useRef(null)
  const keyboardRecordingLaneRef = useRef(null)

  const [activeLaneRecording, setActiveLaneRecording] = useState(null) // 1 or 2

  const { isRecording, startRecording, stopRecording, analyser, micError } =
    useAudioRecorder()

  useEffect(() => {
    if (micError) {
      setIsDrawerOpen(true)
      setTranscriptionData({ source: "Microphone", text: "Access Failed" })
      setTranslationData({
        target: "Error",
        text: `${micError} (HTTPS is required when accessing from remote devices)`,
      })
    }
  }, [micError])

  const stopSpeaking = useCallback(() => {
    if (onlineAudioPlayerRef.current) {
      onlineAudioPlayerRef.current.pause()
      onlineAudioPlayerRef.current = null
    }
  }, [])

  // Speak text via /api/tts, splitting into ~180-char chunks and chaining
  // playback so long translations don't overflow a single TTS request.
  const playTTS = useCallback(
    (text, targetLang) => {
      if (!text) return
      stopSpeaking()

      const chunks = splitTextIntoSpeechChunks(text)
      if (chunks.length === 0) return

      let chunkIndex = 0

      const playNextChunk = () => {
        if (chunkIndex >= chunks.length) {
          stopSpeaking()
          return
        }
        const ttsUrl = `/api/tts?text=${encodeURIComponent(chunks[chunkIndex])}&lang=${encodeURIComponent(targetLang)}`
        const player = new Audio(ttsUrl)
        player.volume = 1.0
        onlineAudioPlayerRef.current = player

        player.onended = () => {
          chunkIndex++
          playNextChunk()
        }
        player.onerror = () => {
          stopSpeaking()
          alert("TTS playback failed. Backend server may be offline.")
        }
        player.play().catch((e) => {
          console.error("Audio play error:", e)
          stopSpeaking()
        })
      }

      playNextChunk()
    },
    [stopSpeaking],
  )

  // Recording triggers
  const handleRecordStart = useCallback(
    async (lane) => {
      if (
        isRecording ||
        activeLaneRecording !== null ||
        recordingHoldRef.current !== null
      )
        return
      recordingHoldRef.current = lane
      stopSpeaking()

      setActivePerson((prev) => {
        if (prev !== lane) playBlip("speaker")
        return lane
      })
      setActiveLaneRecording(lane)
      playBlip("ping")

      const ok = await startRecording()
      if (!ok) {
        recordingHoldRef.current = null
        setActiveLaneRecording(null)
        return
      }

      if (recordingHoldRef.current !== lane) {
        setActiveLaneRecording(null)
        const audioData = await stopRecording()
        if (audioData) {
          processTranslation(lane, audioData.base64Data)
        }
      }
    },
    [
      isRecording,
      activeLaneRecording,
      stopSpeaking,
      startRecording,
      stopRecording,
      language1,
      language2,
      config,
      playTTS,
    ],
  )

  const handleRecordStop = useCallback(async (lane) => {
    const recordedLane = activeLaneRecording ?? recordingHoldRef.current
    if (lane !== recordedLane) return
    recordingHoldRef.current = null
    if (!isRecording) return

    setActiveLaneRecording(null)
    const audioData = await stopRecording()

    if (audioData) {
      processTranslation(recordedLane, audioData.base64Data)
    }
  }, [
    isRecording,
    activeLaneRecording,
    stopRecording,
    language1,
    language2,
    config,
    playTTS,
  ])

  const handleLaneHoldStart = useCallback(
    (lane) => handleRecordStart(lane),
    [handleRecordStart],
  )

  const handleLaneHoldEnd = useCallback(
    (lane) => handleRecordStop(lane),
    [handleRecordStop],
  )

  // Translation Pipeline
  const processTranslation = async (lane, base64Data) => {
    setIsDrawerOpen(true)

    const person1Language = AVAILABLE_LANGUAGES.find(
      ({ code }) => code === language1,
    )
    const person2Language = AVAILABLE_LANGUAGES.find(
      ({ code }) => code === language2,
    )
    const src = lane === 1 ? person1Language : person2Language
    const dst = lane === 1 ? person2Language : person1Language

    setTranscriptionData({
      source: `${src.name} (Source)`,
      text: "Analyzing voice input...",
    })
    setTranslationData({
      target: `${dst.name} (Translation)`,
      text: "Translating...",
    })
    setMetaText("")

    try {
      // 1. Transcription
      setTranscriptionData((prev) => ({ ...prev, text: "Listening..." }))
      const transcribedText = await transcribeAudio(base64Data, src.code)
      setTranscriptionData((prev) => ({ ...prev, text: transcribedText }))

      if (!transcribedText.trim()) {
        setTranslationData((prev) => ({
          ...prev,
          text: "(No speech detected)",
        }))
        return
      }

      // 2. Translation
      const result = await translateText(transcribedText, {
        ...config,
        modelName: config.modelName,
        systemPrompt: `You are a high-performance translator. Your task is to translate text from ${src.name.split(" ")[0]} into ${dst.name.split(" ")[0]}.\nYou MUST format your response as a valid JSON object matching this structure:\n{\n  "translation": "High-quality, natural translation into ${dst.name.split(" ")[0]}"\n}\nDo NOT return anything else except this JSON object. No Markdown block wraps (no \`\`\`json), no introductory text, no conversational text. Start directly with "{" and end directly with "}".`,
      })

      setTranslationData((prev) => ({ ...prev, text: result.translation }))
      setMetaText(`Duration: ${result.duration}s | Tokens: ${result.tokens}`)

      if (config.enableTts) {
        playTTS(result.translation, dst.ttsLang)
      }
    } catch (err) {
      console.error(err)
      setTranscriptionData((prev) => ({
        ...prev,
        text: prev.text === "Listening..." ? "(Transcription failed)" : prev.text,
      }))
      setTranslationData((prev) => ({ ...prev, text: `Error: ${err.message}` }))
    }
  }

  // Push-to-talk keyboard control (two modes, see README):
  // landscape = one "active person" driven by Space/Z;
  // vertical   = independent per-lane recording keys (Z/X).
  // keydown starts recording, keyup stops — e.repeat guards auto-repeat.
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(e.target.tagName))
        return
      const key = e.key.toLowerCase()

      if (config.keyboardMode === "landscape") {
        if (key === " " || e.key === "Spacebar") {
          e.preventDefault()
          if (!isRecording) {
            playBlip("speaker")
            setActivePerson((p) => (p === 1 ? 2 : 1))
          }
        } else if (key === "z") {
          e.preventDefault()
          if (
            !e.repeat &&
            !isRecording &&
            recordingHoldRef.current === null
          ) {
            keyboardRecordingLaneRef.current = activePerson
            handleRecordStart(activePerson)
          }
        }
      } else {
        if (key === "z") {
          e.preventDefault()
          if (
            !e.repeat &&
            !isRecording &&
            recordingHoldRef.current === null
          ) {
            keyboardRecordingLaneRef.current = 1
            handleRecordStart(1)
          }
        } else if (key === "x") {
          e.preventDefault()
          if (
            !e.repeat &&
            !isRecording &&
            recordingHoldRef.current === null
          ) {
            keyboardRecordingLaneRef.current = 2
            handleRecordStart(2)
          }
        }
      }
    }

    const handleKeyUp = (e) => {
      if (["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(e.target.tagName))
        return
      const key = e.key.toLowerCase()

      if (config.keyboardMode === "landscape") {
        if (key === "z" && keyboardRecordingLaneRef.current !== null) {
          const lane = keyboardRecordingLaneRef.current
          keyboardRecordingLaneRef.current = null
          handleRecordStop(lane)
        }
      } else {
        if (key === "z" && keyboardRecordingLaneRef.current === 1) {
          keyboardRecordingLaneRef.current = null
          handleRecordStop(1)
        }
        if (key === "x" && keyboardRecordingLaneRef.current === 2) {
          keyboardRecordingLaneRef.current = null
          handleRecordStop(2)
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)
    return () => {
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
    }
  }, [
    config.keyboardMode,
    isRecording,
    activePerson,
    activeLaneRecording,
    handleRecordStart,
    handleRecordStop,
  ])

  return (
    <div className="translator-envelope">
      <ResponseDrawer
        isActive={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        transcriptionSource={transcriptionData.source}
        transcriptionText={transcriptionData.text}
        translationTarget={translationData.target}
        translationText={translationData.text}
        metaText={metaText}
      />

      <main className="translator-workspace">
        <div className="languages-container">
          <LanguageLane
            laneId={1}
            laneLabel="1"
            languages={AVAILABLE_LANGUAGES}
            currentIndex={AVAILABLE_LANGUAGES.findIndex(
              ({ code }) => code === language1,
            )}
            isRecording={activeLaneRecording === 1}
            isActivePerson={
              config.keyboardMode === "landscape" && activePerson === 1
            }
            disabled={activeLaneRecording !== null && activeLaneRecording !== 1}
            onHoldStart={() => handleLaneHoldStart(1)}
            onHoldEnd={() => handleLaneHoldEnd(1)}
          />
          <LanguageLane
            laneId={2}
            laneLabel="2"
            languages={AVAILABLE_LANGUAGES}
            currentIndex={AVAILABLE_LANGUAGES.findIndex(
              ({ code }) => code === language2,
            )}
            isRecording={activeLaneRecording === 2}
            isActivePerson={
              config.keyboardMode === "landscape" && activePerson === 2
            }
            disabled={activeLaneRecording !== null && activeLaneRecording !== 2}
            onHoldStart={() => handleLaneHoldStart(2)}
            onHoldEnd={() => handleLaneHoldEnd(2)}
          />
        </div>

        <Visualizer
          activePerson={activePerson}
          isRecording={isRecording}
          analyser={analyser}
          barsCount={parseInt(config.visualizerBars, 10)}
        />
      </main>
    </div>
  )
}

export default TranslatorApp
