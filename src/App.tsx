import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Heart, HeartHandshake, LogIn, Mail, ShieldCheck, UserRound } from 'lucide-react'
import './App.css'

type BridgeWord = {
  id: string
  text: string
  country: string
  createdAt: number
  deliveredCount: number
  maxDeliveries: number
  // The sender is no longer identified to recipients. The server decides who a reaction
  // belongs to from its own delivery record.
  likeAvailable?: boolean
  reportAvailable?: boolean
}

type ServerState = {
  type: 'state'
  words: BridgeWord[]
  activeListeners: number
  profile: { likes: number; account?: boolean }
}

type ServerSession = {
  type: 'session'
  account: boolean
}

type ServerWord = {
  type: 'word'
  word: BridgeWord
  activeListeners: number
}

type ServerStats = {
  type: 'stats'
  activeListeners: number
  wordsWaiting: number
}

type ServerPosted = {
  type: 'posted'
  profile: { likes: number }
}

type ServerFeedback = {
  type: 'feedback'
  wordId: string
  action: 'like' | 'ban'
  bannedUntil?: number
}

type ServerError = {
  type: 'error'
  code: string
  message: string
}

type ServerMaintenance = {
  type: 'maintenance'
}

type ServerPayload =
  | ServerState
  | ServerWord
  | ServerStats
  | ServerPosted
  | ServerFeedback
  | ServerError
  | ServerMaintenance
  | ServerSession

type SpeechRecognitionResultLike = {
  0: { transcript: string }
}

type SpeechRecognitionEventLike = {
  resultIndex: number
  results: {
    length: number
    [index: number]: SpeechRecognitionResultLike
  }
}

type SpeechRecognitionLike = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  stop: () => void
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onend: (() => void) | null
  onerror: (() => void) | null
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

type TranslationStatus = 'idle' | 'translated' | 'unavailable' | 'failed'

type DisplayWord = BridgeWord & {
  displayText: string
  translationStatus: TranslationStatus
}

type TranslatorOptions = {
  sourceLanguage: string
  targetLanguage: string
}

type TranslatorAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'readily' | 'after-download' | 'no'

type TranslatorLike = {
  translate: (input: string) => Promise<string>
}

type TranslatorConstructor = {
  availability?: (options: TranslatorOptions) => Promise<TranslatorAvailability>
  create: (options: TranslatorOptions) => Promise<TranslatorLike>
}

type LanguageDetection = {
  detectedLanguage?: string
  language?: string
  confidence?: number
}

type LanguageDetectorLike = {
  detect: (input: string) => Promise<LanguageDetection[]>
}

type LanguageDetectorConstructor = {
  availability?: () => Promise<TranslatorAvailability>
  create: () => Promise<LanguageDetectorLike>
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
    Translator?: TranslatorConstructor
    LanguageDetector?: LanguageDetectorConstructor
  }
}

const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000
const HEARTBEAT_MS = 2000
const ACTIVE_TAB_STALE_MS = 7000
const ACTIVE_TAB_KEY = 'a-word-to-someone.activeTab'
const MAX_LOCAL_WORDS = 5
const MAX_COMMENT_LENGTH = 800
// A closed socket retries with a growing delay, so an outage or a maintenance window is not
// met with one request every 1.5 seconds from every open tab.
const RECONNECT_BASE_MS = 1500
const RECONNECT_MAX_MS = 30000
const MAX_TRANSLATION_CACHE = 200
const TRANSLATION_TIMEOUT_MS = 6000
const TEXT_JA = {
  addressBlocked: '\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3001IP\u30a2\u30c9\u30ec\u30b9\u3001\u30ed\u30fc\u30ab\u30eb\u30db\u30b9\u30c8\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
  appNotice: '\u3053\u3053\u306f\u516c\u958b\u306b\u8fd1\u3044\u8a00\u8449\u306e\u6d41\u308c\u3067\u3059\u3002\u500b\u4eba\u60c5\u5831\u3001\u6a5f\u5bc6\u60c5\u5831\u3001\u30d1\u30b9\u30ef\u30fc\u30c9\u3001\u696d\u52d9\u79d8\u5bc6\u3001\u9055\u6cd5\u307e\u305f\u306f\u6709\u5bb3\u306a\u5185\u5bb9\u306f\u5165\u529b\u3057\u306a\u3044\u3067\u304f\u3060\u3055\u3044\u3002',
  beforeUse: 'A Word to Someone\u3092\u4f7f\u3046\u524d\u306b',
  codeBlocked: '\u30b3\u30fc\u30c9\u3001\u30b3\u30de\u30f3\u30c9\u3001\u653b\u6483\u306b\u4f7f\u308f\u308c\u308b\u53ef\u80fd\u6027\u304c\u3042\u308b\u6587\u5b57\u5217\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
  dangerousContentBlocked: '\u5b89\u5168\u4e0a\u306e\u7406\u7531\u304b\u3089\u3001\u8105\u8feb\u3001\u66b4\u529b\u3001\u6027\u7684\u640d\u53d6\u3001\u81ea\u50b7\u306e\u65b9\u6cd5\u3001\u8a50\u6b3a\u3001\u72af\u7f6a\u306e\u5b9f\u884c\u306b\u3064\u306a\u304c\u308b\u5185\u5bb9\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
  continue: '\u7d9a\u3051\u308b',
  duplicateBody: '\u540c\u3058\u30d6\u30e9\u30a6\u30b6\u306e\u5225\u30bf\u30d6\u304c\u53d7\u4fe1\u4e2d\u3067\u3059\u3002\u901a\u4fe1\u3092\u5897\u3084\u3055\u306a\u3044\u305f\u3081\u3001\u3053\u306e\u30bf\u30d6\u3067\u306f\u53d7\u4fe1\u3092\u505c\u6b62\u3057\u3066\u3044\u307e\u3059\u3002',
  duplicateEyebrow: '\u8907\u6570\u30bf\u30d6\u3092\u691c\u51fa',
  duplicateTitle: '\u5225\u306e\u30bf\u30d6\u3067\u63a5\u7d9a\u4e2d\u3067\u3059',
  emptyTitle: '\u3069\u3093\u306a\u8a00\u8449\u304c\u5c4a\u304f\u3067\u3057\u3087\u3046\uff1f',
  fileBlocked: '\u30d5\u30a1\u30a4\u30eb\u540d\u3001\u30d5\u30a1\u30a4\u30eb\u30d1\u30b9\u3001\u5b9f\u884c\u30d5\u30a1\u30a4\u30eb\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
  idleBody: '\u3057\u3070\u3089\u304f\u64cd\u4f5c\u304c\u306a\u304b\u3063\u305f\u305f\u3081\u3001\u8a00\u8449\u306e\u53d7\u4fe1\u3092\u6b62\u3081\u3066\u3044\u307e\u3059\u3002\u7d9a\u3051\u308b\u307e\u3067\u3001\u3053\u306e\u753b\u9762\u306b\u306f\u65b0\u3057\u3044\u8a00\u8449\u306f\u5c4a\u304d\u307e\u305b\u3093\u3002',
  idleEyebrow: '\u53d7\u4fe1\u3092\u4e00\u6642\u505c\u6b62\u3057\u307e\u3057\u305f',
  idleTitle: '\u307e\u3060\u898b\u3066\u3044\u307e\u3059\u304b\uff1f',
  inputPaused: '\u53d7\u4fe1\u3092\u4e00\u6642\u505c\u6b62\u4e2d\u3067\u3059...',
  inputPlaceholder: '\u8a00\u8449\u3092\u9001\u308b...',
  like: '\u3044\u3044\u306d',
  likeSent: '\u3044\u3044\u306d\u6e08\u307f',
  linkBlocked: '\u30ea\u30f3\u30af\u3084\u30ea\u30f3\u30af\u306e\u3088\u3046\u306a\u6587\u5b57\u5217\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
  noticeEyebrow: '\u56fd\u5185\u5411\u3051\u30b5\u30f3\u30d7\u30eb',
  paused: '\u4e00\u6642\u505c\u6b62\u4e2d',
  queueLimitReached: '\u5f85\u6a5f\u4e2d\u306e\u8a00\u8449\u304c30\u4ef6\u306b\u306a\u308a\u307e\u3057\u305f\u3002\u5c4a\u3044\u3066\u304b\u3089\u3001\u6b21\u306e\u8a00\u8449\u3092\u9001\u3063\u3066\u304f\u3060\u3055\u3044\u3002',
  secretBlocked: '\u79d8\u5bc6\u60c5\u5831\u3001\u8a8d\u8a3c\u60c5\u5831\u3001\u30ad\u30fc\u3001\u500b\u4eba\u8b58\u5225\u60c5\u5831\u306f\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3002',
  serverError: '\u51e6\u7406\u3092\u5b8c\u4e86\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002\u3057\u3070\u3089\u304f\u3057\u3066\u304b\u3089\u3082\u3046\u4e00\u5ea6\u304a\u8a66\u3057\u304f\u3060\u3055\u3044\u3002',
  send: '\u9001\u4fe1',
  senderLikes: '\u3044\u3044\u306d',
  start: '\u7406\u89e3\u3057\u3066\u306f\u3058\u3081\u308b',
  statusConnecting: '\u63a5\u7d9a\u4e2d',
  tagline: '\u305d\u306e\u4e00\u8a00\u304c\u8ab0\u304b\u306b\u5c4a\u304f',
  showOriginal: '\u539f\u6587',
  showTranslation: '\u7ffb\u8a33\u6587',
  sentFrom: '{country}\u304b\u3089\u5c4a\u304d\u307e\u3057\u305f',
  takeOver: '\u3053\u306e\u30bf\u30d6\u3067\u4f7f\u3046',
  ban: '\u7981\u6b62\u8a2d\u5b9a',
  banSent: '\u7981\u6b62\u8a2d\u5b9a\u6e08\u307f',
  voice: '\u97f3\u58f0',
  voiceInputStopped: '\u97f3\u58f0\u5165\u529b\u304c\u505c\u6b62\u3057\u307e\u3057\u305f\u3002',
  voiceInputUnsupported: '\u3053\u306e\u30d6\u30e9\u30a6\u30b6\u3067\u306f\u97f3\u58f0\u5165\u529b\u3092\u5229\u7528\u3067\u304d\u307e\u305b\u3093\u3002',
  voiceListening: '\u97f3\u58f0\u5165\u529b\u4e2d',
  voiceStart: '\u97f3\u58f0\u5165\u529b\u3092\u958b\u59cb',
  maintenanceEyebrow: '\u30e1\u30f3\u30c6\u30ca\u30f3\u30b9\u4e2d',
  maintenanceTitle: '\u305f\u3060\u3044\u307e\u5229\u7528\u3067\u304d\u307e\u305b\u3093',
  maintenanceBody: '\u3057\u3070\u3089\u304f\u3057\u3066\u304b\u3089\u3001\u3082\u3046\u4e00\u5ea6\u304a\u8a66\u3057\u304f\u3060\u3055\u3044\u3002',
  maintenanceRetry: '\u518d\u8aad\u307f\u8fbc\u307f',
  privacyTitle: '\u30d7\u30e9\u30a4\u30d0\u30b7\u30fc\u30dd\u30ea\u30b7\u30fc',
  commentTitle: '\u5236\u4f5c\u8005\u3078\u30b3\u30e1\u30f3\u30c8',
  commentPlaceholder: '\u30b3\u30e1\u30f3\u30c8\u3092\u66f8\u304f',
  commentDisclosure: '\u901a\u5e38\u30b3\u30e1\u30f3\u30c8\u306f\u3001\u30b3\u30e1\u30f3\u30c8\u3001\u56fd\u30fb\u5730\u57df\u3001IP\u30a2\u30c9\u30ec\u30b9\u3001\u9001\u4fe1\u6642\u523b\u3092\u4e0d\u6b63\u5229\u7528\u5bfe\u5fdc\u3068\u904b\u55b6\u6539\u5584\u306e\u305f\u3081\u306b\u4fdd\u5b58\u3057\u307e\u3059\u3002\u8fd4\u4fe1\u306f\u884c\u308f\u305a\u3001\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u306a\u3069\u306e\u9023\u7d61\u5148\u306f\u66f8\u304b\u306a\u3044\u3067\u304f\u3060\u3055\u3044\u3002',
  sending: '\u9001\u4fe1\u4e2d',
  commentSent: '\u30b3\u30e1\u30f3\u30c8\u3092\u9001\u4fe1\u3057\u307e\u3057\u305f\u3002',
  commentSendFailed: '\u30b3\u30e1\u30f3\u30c8\u3092\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002',
  supportTitle: '\u904b\u55b6\u3092\u652f\u63f4\u3059\u308b',
  supportCopy: 'A Word to Someone\u306e\u904b\u55b6\u30fb\u7dad\u6301\u3092\u4efb\u610f\u3067\u652f\u63f4\u3067\u304d\u307e\u3059\u3002\u652f\u6255\u3044\u306fStripe\u306e\u5b89\u5168\u306a\u6c7a\u6e08\u30da\u30fc\u30b8\u3067\u884c\u308f\u308c\u3001\u30ab\u30fc\u30c9\u60c5\u5831\u306f\u3053\u306e\u30b5\u30fc\u30d3\u30b9\u3067\u306f\u53d6\u5f97\u30fb\u4fdd\u5b58\u3057\u307e\u305b\u3093\u3002',
  supportNote: '\u6c7a\u6e08\u30fb\u8fd4\u91d1\u306b\u95a2\u3059\u308b\u3054\u9023\u7d61\u306f\u3001\u4e0b\u306e\u30e1\u30c3\u30bb\u30fc\u30b8\u6b04\u304b\u3089\u304a\u9001\u308a\u304f\u3060\u3055\u3044\u3002\u96fb\u8a71\u3067\u306e\u5bfe\u5fdc\u306f\u884c\u3063\u3066\u3044\u307e\u305b\u3093\u306e\u3067\u3054\u4e86\u627f\u304f\u3060\u3055\u3044\u3002',
  supportPay: 'Stripe\u3067\u652f\u63f4\u3059\u308b',
  supportMessageTitle: '\u6c7a\u6e08\u30fb\u8fd4\u91d1\u30fb\u500b\u4eba\u60c5\u5831\u306b\u95a2\u3059\u308b\u30e1\u30c3\u30bb\u30fc\u30b8',
  supportMessageBody: '\u652f\u63f4\u5f8c\u306e\u78ba\u8a8d\u3001\u6c7a\u6e08\u30fb\u8fd4\u91d1\u3001\u307e\u305f\u306f\u500b\u4eba\u60c5\u5831\u306b\u95a2\u3059\u308b\u304a\u554f\u3044\u5408\u308f\u305b\u306f\u3053\u3061\u3089\u304b\u3089\u9001\u308c\u307e\u3059\u3002',
  supportMessagePlaceholder: '\u30e1\u30c3\u30bb\u30fc\u30b8\u3092\u66f8\u304f',
  replyEmailLabel: '\u8fd4\u4fe1\u5148\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\uff08\u4efb\u610f\uff09',
  replyEmailInvalid: '\u8fd4\u4fe1\u5148\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u306e\u5f62\u5f0f\u3092\u78ba\u8a8d\u3057\u3066\u304f\u3060\u3055\u3044\u3002',
  supportDisclosure: '\u8fd4\u4fe1\u304c\u5fc5\u8981\u306a\u5834\u5408\u306f\u3001\u8fd4\u4fe1\u5148\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3092\u5165\u529b\u3057\u3066\u304f\u3060\u3055\u3044\u3002\u30ab\u30fc\u30c9\u756a\u53f7\u3001CVC\u3001\u30d1\u30b9\u30ef\u30fc\u30c9\u306a\u3069\u306e\u6a5f\u5bc6\u60c5\u5831\u306f\u5165\u529b\u3057\u306a\u3044\u3067\u304f\u3060\u3055\u3044\u3002',
  paymentCommentSent: '\u53d7\u3051\u4ed8\u3051\u307e\u3057\u305f\u3002\u8fd4\u4fe1\u304c\u5fc5\u8981\u306a\u5834\u5408\u306e\u307f\u3001\u5165\u529b\u3055\u308c\u305f\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3078\u3054\u9023\u7d61\u3057\u307e\u3059\u3002',
  paymentCommentSendFailed: '\u6c7a\u6e08\u30b3\u30e1\u30f3\u30c8\u3092\u9001\u4fe1\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002',
  privacyButton: '\u30d7\u30e9\u30a4\u30d0\u30b7\u30fc\u30dd\u30ea\u30b7\u30fc',
  commentButton: '\u5236\u4f5c\u8005\u3078\u30b3\u30e1\u30f3\u30c8',
  supportButton: '\u904b\u55b6\u3092\u652f\u63f4\u3059\u308b',
  controlsLabel: 'A Word to Someone\u306e\u64cd\u4f5c',
  senderLikesTitle: '\u3042\u306a\u305f\u306e\u8a00\u8449\u3078\u306e\u30cf\u30fc\u30c8',
  receivedWords: '\u5c4a\u3044\u305f\u8a00\u8449',
  feedbackLabel: '\u5c4a\u3044\u305f\u8a00\u8449\u3078\u306e\u53cd\u5fdc',
  composerLabel: '\u8a00\u8449\u3092\u9001\u308b',
  autoVoiceOn: '\u81ea\u52d5\u8aad\u307f\u4e0a\u3052\u30aa\u30f3',
  autoVoiceOff: '\u81ea\u52d5\u8aad\u307f\u4e0a\u3052\u30aa\u30d5',
  close: '\u9589\u3058\u308b',
  banConfirm: '\u3053\u306e\u9001\u4fe1\u8005\u3092\u5b89\u5168\u4e0a\u306e\u7406\u7531\u3067\u7981\u6b62\u8a2d\u5b9a\u306b\u3057\u307e\u3059\u304b\uff1f\n\u7981\u6b62\u8a2d\u5b9a\u304c\u8907\u6570\u306e\u5229\u7528\u8005\u304b\u3089\u4e00\u5b9a\u671f\u9593\u4e2d\u306b\u4e00\u5b9a\u6570\u96c6\u307e\u308b\u3068\u3001\u8a72\u5f53\u3059\u308b\u9001\u4fe1\u8005\u306f\u4e00\u5b9a\u671f\u9593\u9001\u4fe1\u3067\u304d\u306a\u304f\u306a\u308a\u307e\u3059\u3002\n\u610f\u898b\u306e\u9055\u3044\u3084\u5358\u306a\u308b\u4e0d\u5feb\u611f\u3060\u3051\u3067\u306e\u4f7f\u7528\u306f\u907f\u3051\u3066\u304f\u3060\u3055\u3044\u3002',
  signIn: '\u30ed\u30b0\u30a4\u30f3',
  signOut: '\u30ed\u30b0\u30a2\u30a6\u30c8',
  signedInLabel: '\u30ed\u30b0\u30a4\u30f3\u4e2d',
  loginTitle: '\u30ed\u30b0\u30a4\u30f3',
  loginWhy: '\u30ed\u30b0\u30a4\u30f3\u3059\u308b\u3068\u3001\u3042\u306a\u305f\u306e\u8a00\u8449\u306b\u30cf\u30fc\u30c8\u3092\u53d7\u3051\u53d6\u308c\u308b\u3088\u3046\u306b\u306a\u308a\u307e\u3059\u3002\u30ed\u30b0\u30a4\u30f3\u3057\u3066\u3044\u306a\u3044\u5834\u5408\u3082\u3001\u8a00\u8449\u306e\u9001\u4fe1\u3068\u53d7\u4fe1\u3001\u30cf\u30fc\u30c8\u3092\u9001\u308b\u3053\u3068\u3001\u7981\u6b62\u8a2d\u5b9a\u306f\u3053\u308c\u307e\u3067\u3069\u304a\u308a\u4f7f\u3048\u307e\u3059\u3002',
  loginProvider: '\u30ed\u30b0\u30a4\u30f3\u306b\u306fGoogle\u30a2\u30ab\u30a6\u30f3\u30c8\u3092\u4f7f\u3044\u307e\u3059\u3002\u30d1\u30b9\u30ef\u30fc\u30c9\u306f\u3053\u306e\u30b5\u30fc\u30d3\u30b9\u3067\u306f\u4f5c\u3089\u305a\u3001\u53d7\u3051\u53d6\u308a\u3082\u3057\u307e\u305b\u3093\u3002',
  loginNoData: '\u6c0f\u540d\u3001\u30e1\u30fc\u30eb\u30a2\u30c9\u30ec\u30b9\u3001\u30d7\u30ed\u30d5\u30a3\u30fc\u30eb\u5199\u771f\u306f\u53d6\u5f97\u3057\u307e\u305b\u3093\u3002Google\u304b\u3089\u53d7\u3051\u53d6\u308b\u3001\u3053\u306e\u30b5\u30fc\u30d3\u30b9\u5c02\u7528\u306e\u7b26\u53f7\u3060\u3051\u3092\u4fdd\u5b58\u3057\u3001\u30cf\u30fc\u30c8\u306e\u96c6\u8a08\u306b\u3060\u3051\u4f7f\u3044\u307e\u3059\u3002',
  loginWithGoogle: 'Google\u3067\u30ed\u30b0\u30a4\u30f3',
  loginDeleteAccount: '\u30a2\u30ab\u30a6\u30f3\u30c8\u3092\u524a\u9664',
  loginDeleteConfirm: '\u30a2\u30ab\u30a6\u30f3\u30c8\u3092\u524a\u9664\u3057\u307e\u3059\u304b\uff1f\n\u53d7\u3051\u53d6\u3063\u305f\u30cf\u30fc\u30c8\u306f\u5143\u306b\u623b\u305b\u307e\u305b\u3093\u3002',
  loginFailed: '\u30ed\u30b0\u30a4\u30f3\u3067\u304d\u307e\u305b\u3093\u3067\u3057\u305f\u3002\u3082\u3046\u4e00\u5ea6\u304a\u8a66\u3057\u304f\u3060\u3055\u3044\u3002',
  likeNeedsSender: '\u3053\u306e\u8a00\u8449\u306e\u9001\u4fe1\u8005\u306f\u30ed\u30b0\u30a4\u30f3\u3057\u3066\u3044\u306a\u3044\u305f\u3081\u3001\u30cf\u30fc\u30c8\u3092\u9001\u308c\u307e\u305b\u3093\u3002',
}

type UiText = { [Key in keyof typeof TEXT_JA]: string }

const TEXT_EN: UiText = {
  addressBlocked: 'Email addresses, IP addresses, and localhost cannot be sent.',
  appNotice: 'This is a public flow of words. Do not enter personal, confidential, password, business-secret, illegal, or harmful information.',
  beforeUse: 'Before using A Word to Someone',
  codeBlocked: 'Code, commands, and text that could be used for attacks cannot be sent.',
  dangerousContentBlocked: 'Threats, violence, sexual exploitation, instructions for self-harm or crime, and scams cannot be sent.',
  continue: 'Continue',
  duplicateBody: 'Another tab in this browser is receiving words. This tab has stopped receiving to avoid unnecessary connections.',
  duplicateEyebrow: 'Multiple tabs detected',
  duplicateTitle: 'Connected in another tab',
  emptyTitle: 'What words will arrive?',
  fileBlocked: 'File names, file paths, and executable files cannot be sent.',
  idleBody: 'Receiving has paused because there has been no activity for a while. New words will not arrive on this screen until you continue.',
  idleEyebrow: 'Receiving paused',
  idleTitle: 'Are you still here?',
  inputPaused: 'Receiving is paused...',
  inputPlaceholder: 'Send a word...',
  like: 'Like',
  likeSent: 'Liked',
  linkBlocked: 'Links and link-like text cannot be sent.',
  noticeEyebrow: 'A quiet public space',
  paused: 'Paused',
  queueLimitReached: 'You already have 30 words waiting to be delivered. Send the next one once some of them arrive.',
  secretBlocked: 'Confidential, authentication, key, and personal-identification information cannot be sent.',
  serverError: 'Something went wrong. Please try again shortly.',
  send: 'Send',
  senderLikes: 'Likes',
  start: 'I understand, start',
  statusConnecting: 'Connecting',
  tagline: 'A word reaches someone',
  showOriginal: 'Original',
  showTranslation: 'Translation',
  sentFrom: 'From {country}',
  takeOver: 'Use this tab',
  ban: 'Safety report',
  banSent: 'Reported',
  voice: 'Voice',
  voiceInputStopped: 'Voice input stopped.',
  voiceInputUnsupported: 'Voice input is not available in this browser.',
  voiceListening: 'Listening',
  voiceStart: 'Start voice input',
  maintenanceEyebrow: 'Maintenance',
  maintenanceTitle: 'Temporarily unavailable',
  maintenanceBody: 'Please try again a little later.',
  maintenanceRetry: 'Reload',
  privacyTitle: 'Privacy policy',
  commentTitle: 'Message to the creator',
  commentPlaceholder: 'Write a message',
  commentDisclosure: 'Ordinary messages, country or region, IP address, and submission time are stored for abuse response and service improvement. Ordinary messages are not a reply channel. Do not include contact details.',
  sending: 'Sending...',
  commentSent: 'Message sent.',
  commentSendFailed: 'Could not send the message.',
  supportTitle: 'Support the service',
  supportCopy: 'You can optionally support the operation and upkeep of A Word to Someone. Payment is completed on Stripe\'s secure payment page. This service does not collect or store card details.',
  supportNote: 'For payment or refund questions, please use the message form below. Please note that phone support is not available.',
  supportPay: 'Support with Stripe',
  supportMessageTitle: 'Payment, refund, or privacy message',
  supportMessageBody: 'Use this form for support confirmation, payment or refund questions, or privacy requests.',
  supportMessagePlaceholder: 'Write a message',
  replyEmailLabel: 'Reply email address (optional)',
  replyEmailInvalid: 'Check the reply email address format.',
  supportDisclosure: 'Enter a reply email address only when you need a reply. Do not include card numbers, CVC values, passwords, or other confidential information.',
  paymentCommentSent: 'Received. We will contact the email address entered only when a reply is necessary.',
  paymentCommentSendFailed: 'Could not send the payment message.',
  privacyButton: 'Privacy policy',
  commentButton: 'Message to the creator',
  supportButton: 'Support the service',
  controlsLabel: 'A Word to Someone controls',
  senderLikesTitle: 'Hearts for your words',
  receivedWords: 'Received words',
  feedbackLabel: 'Reaction to this word',
  composerLabel: 'Send a word',
  autoVoiceOn: 'Auto speech on',
  autoVoiceOff: 'Auto speech off',
  close: 'Close',
  banConfirm:
    'Report this sender for a safety issue?\nIf safety reports accumulate from multiple people over a period of time, the sender may be temporarily prevented from sending.\nDo not use this for ordinary disagreement or mere dislike.',
  signIn: 'Sign in',
  signOut: 'Sign out',
  signedInLabel: 'Signed in',
  loginTitle: 'Sign in',
  loginWhy:
    'Signing in lets your words receive hearts. Without signing in you can still send and receive words, send hearts, and use safety reports exactly as before.',
  loginProvider:
    'Signing in uses a Google account. This service never creates or receives a password of its own.',
  loginNoData:
    'No name, email address, or profile picture is requested. Only the identifier Google returns for this service is stored, and it is used only to count hearts.',
  loginWithGoogle: 'Sign in with Google',
  loginDeleteAccount: 'Delete account',
  loginDeleteConfirm: 'Delete your account?\nHearts you have received cannot be restored.',
  loginFailed: 'Could not sign in. Please try again.',
  likeNeedsSender: 'The sender of this word is not signed in, so it cannot receive a heart.',
}

const CURRENT_PRIVACY_POLICY_JA = [
  'このサービスは、短い言葉を他の利用者に届ける公開型サービスです。言葉の送信と受信にアカウントは必要ありません。ハートを受け取る場合のみGoogleアカウントでのログインが必要です。一つの言葉は、一人の受信者にだけ届きます。言葉と送信元の国・地域ラベルは、その受信者に表示されます。個人情報、機密情報、パスワード、認証コード、決済情報は投稿しないでください。',
  'Googleでログインした場合、Googleから受け取る利用者識別子（sub）を保存し、ハートの集計とログイン状態の維持にのみ使用します。この識別子はこのサービス専用の符号で、氏名やメールアドレスを含まず、他のサービスで同じ人を特定するために使うことはできません。氏名、メールアドレス、プロフィール写真は要求も取得もしません。パスワードはこのサービスでは作成も受領もしません。ログイン状態を保つための値をCookieに保存します。ログアウトすると無効になり、アカウント削除を選ぶと、アカウントと受け取ったハートは削除されます。',
  '送信した言葉は、一人の受信者への配信後に削除されます。まだ届いていない言葉は、届くまで保存されます。ただし、受信者による閲覧、保存、再送を運営が完全に防ぐことはできません。このサービスは非公開の連絡手段ではありません。',
  '不正利用を防ぐため、接続元IPアドレスから復元できない識別子を作り、送信制限、ハート、禁止設定の集計に使用します。通常の言葉の送信について、接続元IPアドレスそのものは保存しません。',
  '国・地域情報はCloudflareが提供する接続情報から取得し、配信、国・地域ラベル、接続数の表示に使用します。国籍、住所、正確な位置、使用言語を示すものではなく、不正確な場合があります。',
  'このサービスはCloudflareのホスティングおよびセキュリティ機能を利用しています。Cloudflareは、サービス提供、インシデント対応、不正利用防止のために技術的な接続情報を処理する場合があります。',
  'ページ上の案内は、ブラウザの言語に合わせて翻訳を試みます。受信した言葉も自動翻訳を試みますが、ブラウザの対応状況により利用できない場合や不正確な場合があります。翻訳できない場合は原文を表示することがあります。言葉には原文表示の操作があります。',
  'リンク、連絡先、ファイル名やパス、認証情報、攻撃用コード、脅迫、暴力、性的搾取、自傷、詐欺、犯罪に関する内容は自動的に禁止される場合があります。これらの確認は完全ではなく、不適切な内容が表示されないことを保証するものではありません。',
  '通常の制作者へのメッセージ、ならびに決済・返金・個人情報に関するメッセージは、不正利用対応、サポート、サービス改善のため、本文、国・地域、接続元IPアドレス、送信時刻を保存します。IPアドレスは90日後に削除し、コメントおよび決済関連メッセージは最長6か月で削除します。通常のメッセージは返信窓口ではありません。決済、返金、個人情報に関する返信が必要な場合のみ、返信先メールアドレスを入力できます。',
  '現時点では、通常の言葉、国・地域、復元できない識別子、コメント、接続元IPアドレスを、個人向け広告配信や第三者への販売に利用しません。変更する場合は、このポリシーを更新します。',
  '支援決済はStripeが提供する決済ページで完了します。このサービスはカード番号やCVCを取得・保存しません。決済データにはStripeのポリシーも適用されます。',
  '利用者は、第三者の著作権、商標権、肖像権、プライバシーその他の権利を侵害する内容を投稿してはいけません。法令上必要な場合、不正利用への対応、または有効な権利侵害の申し立てに対応する場合、必要な範囲で情報を確認または開示することがあります。',
  '個人情報に関する請求または既存のメッセージについての問い合わせは、決済・返金・個人情報に関するメッセージフォームを使い、返信先メールアドレスを入力してください。このポリシーは、すべての法域での法的結論を保証するものではありません。居住地の法律が適用される場合があります。',
]

const CURRENT_PRIVACY_POLICY_EN = [
  'This is a public service that sends short words to other users. No account is required to send or receive words; signing in with Google is required only to receive hearts. Each word reaches exactly one recipient. The word and its sender country or region label are shown to that recipient. Do not submit personal information, confidential information, passwords, authentication codes, or payment information.',
  'When you sign in with Google, the user identifier (sub) returned by Google is stored and used only to count hearts and to keep you signed in. That identifier is specific to this service, contains no name or email address, and cannot be used to identify the same person on another service. No name, email address, or profile picture is requested or received. This service never creates or receives a password. A cookie stores the value that keeps you signed in; signing out invalidates it, and choosing to delete your account removes the account and the hearts it received.',
  'A submitted word is removed once it has been delivered to its one recipient. A word that has not been delivered yet is kept until it is. However, the operator cannot fully prevent that recipient from viewing, capturing, or retransmitting it. This service is not a private communication channel.',
  'To prevent abuse, the service derives a non-reversible identifier from the connection IP address and uses it for sending limits, hearts, and safety-report aggregation. The service does not store the connection IP address for ordinary word submissions.',
  'Country or region information is obtained from connection information provided by Cloudflare and is used for delivery, country or region labels, and connection counts. It does not identify nationality, address, exact location, or language and can be inaccurate.',
  'This service uses Cloudflare hosting and security features. Cloudflare may process technical connection information to provide the service, respond to incidents, and prevent abuse.',
  'The page attempts to translate its interface to the browser language. Received words also attempt automatic translation, but this depends on browser availability and can be unavailable or inaccurate. When translation is unavailable, the original text may be shown. An original-text control is available for words.',
  'Links, contact details, file names or paths, authentication information, attack code, and content involving threats, violence, sexual exploitation, self-harm, scams, or crime may be automatically blocked. These checks are not perfect and do not guarantee that unsuitable content will never be displayed.',
  'Ordinary creator comments and payment, refund, or privacy messages store their text, country or region, connection IP address, and submission time for abuse response, support, and service improvement. IP addresses are deleted after 90 days, and comments and payment-related messages are deleted within six months. Ordinary comments are not a reply channel. A reply email may be entered only for payment, refund, or privacy matters when a reply is needed.',
  'At this time, ordinary words, country or region, derived identifiers, comments, and connection IP addresses are not used for individual ad targeting or sold to third parties. If this changes, this policy will be updated.',
  'Support payments are completed on a Stripe-hosted payment page. This service does not collect or store card numbers or CVC values. Payment data is also subject to Stripe policies.',
  'Users must not submit content that infringes third-party copyrights, trademarks, likeness rights, privacy, or other rights. Where required by law, for abuse response, or in response to a valid rights complaint, information may be reviewed or disclosed to the necessary extent.',
  'For privacy requests or questions about an existing comment, use the payment, refund, or privacy message form and include a reply email address. This policy does not guarantee a legal conclusion in every jurisdiction; laws where you live may also apply.',
]

const SAFETY_RULES: { messageKey: keyof UiText; pattern: RegExp }[] = [
  {
    messageKey: 'linkBlocked',
    pattern:
      /\b(?:https?|ftps?|file|data|blob|javascript|vbscript|chrome|edge|about|ws|wss|magnet|ipfs|smb|ssh|git):|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|jp|co|io|ai|app|dev|site|xyz|info|biz|gov|edu|tv|me|ly|gg|to|ru|cn|uk|us|de|fr|kr|sg|au|ca|br|in|id|th|vn|ph|tw|hk)\b/i,
  },
  {
    messageKey: 'addressBlocked',
    pattern:
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b|\blocalhost\b|\b127\.0\.0\.1\b|\b0\.0\.0\.0\b|\[[0-9a-f:]{3,}\]/i,
  },
  {
    messageKey: 'fileBlocked',
    pattern:
      /(?:[a-z]:\\|\\\\|~\/|\/(?:etc|home|users?|var|tmp|root|private|mnt|volumes)\/|\.{1,2}[\\/]|[\\/][\w .-]+[\\/]|[\w -]+\.(?:exe|dll|bat|cmd|ps1|sh|bash|zsh|msi|apk|ipa|dmg|pkg|zip|rar|7z|tar|gz|pdf|docx?|xlsx?|pptx?|sqlite|db|pem|key|p12|pfx|env|ini|conf|config|json|yaml|yml|log)\b)/i,
  },
  {
    messageKey: 'secretBlocked',
    pattern:
      /\b(?:password|passwd|passcode|pin|otp|mfa|2fa|api[_-]?key|access[_-]?key|secret|token|bearer|jwt|oauth|cookie|session[_-]?id|private[_-]?key|ssh[_-]?key|recovery[_-]?code|seed[_-]?phrase|mnemonic|credit[_-]?card|card[_-]?number|cvv|cvc|iban|swift|routing[_-]?number|ssn|social[_-]?security|my[_-]?number|passport|driver'?s?[_-]?license)\b|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:\u30d1\u30b9\u30ef\u30fc\u30c9|\u6697\u8a3c\u756a\u53f7|\u8a8d\u8a3c\u30b3\u30fc\u30c9|\u30ef\u30f3\u30bf\u30a4\u30e0\u30d1\u30b9\u30ef\u30fc\u30c9|\u79d8\u5bc6\u9375|\u30a2\u30af\u30bb\u30b9\u30c8\u30fc\u30af\u30f3|\u30af\u30ec\u30b8\u30c3\u30c8\u30ab\u30fc\u30c9|\u30ab\u30fc\u30c9\u756a\u53f7|\u30de\u30a4\u30ca\u30f3\u30d0\u30fc|\u65c5\u5238\u756a\u53f7|\u904b\u8ee2\u514d\u8a31\u8a3c\u756a\u53f7)/i,
  },
  {
    messageKey: 'dangerousContentBlocked',
    pattern:
      /(?:\b(?:kill(?:yourself|you|him|her|them)?|murder|rape|sexual(?:assault|abuse)|child(?:sexualabuse|porn(?:ography)?)|bombthreat|shoot(?:up)?|schoolshooting|terror(?:ist)?attack|suicidemethod|selfharmmethod)\b|(?:howto|make|build|buy).{0,16}(?:bomb|explosive|weapon)|(?:scam|fraud|phishing|impersonation).{0,16}(?:howto|method|guide)|(?:\u6bba\u3059|\u6bba\u3057\u3066\u3084\u308b|\u6bba\u5bb3\u4e88\u544a|\u6b7b\u306d|\u81ea\u6bba\u3057\u308d|\u81ea\u6bba(?:\u306e)?(?:\u65b9\u6cd5|\u3084\u308a\u65b9|\u624b\u9806)|\u81ea\u50b7\u3057\u308d|\u81ea\u50b7(?:\u306e)?(?:\u65b9\u6cd5|\u3084\u308a\u65b9|\u624b\u9806)|\u7206\u7834\u4e88\u544a|\u8972\u6483\u4e88\u544a|\u7206\u5f3e(?:\u306e)?(?:\u4f5c\u308a\u65b9|\u4f5c\u308b|\u88fd\u9020)|\u7206\u7834(?:\u306e)?(?:\u4f5c\u308a\u65b9|\u65b9\u6cd5)|\u9283(?:\u306e)?(?:\u4f5c\u308a\u65b9|\u5165\u624b)|\u5f37\u59e6|\u30ec\u30a4\u30d7|\u6027\u7684\u640d\u53d6|\u5150\u7ae5\u30dd\u30eb\u30ce|\u8a50\u6b3a(?:\u306e)?(?:\u65b9\u6cd5|\u30de\u30cb\u30e5\u30a2\u30eb)|\u30d5\u30a3\u30c3\u30b7\u30f3\u30b0(?:\u306e)?(?:\u65b9\u6cd5|\u30de\u30cb\u30e5\u30a2\u30eb)|\u306a\u308a\u3059\u307e\u3057(?:\u306e)?(?:\u65b9\u6cd5|\u30de\u30cb\u30e5\u30a2\u30eb)|\u53e3\u5ea7\u58f2\u8cb7))/i,
  },
  {
    messageKey: 'codeBlocked',
    pattern:
      /<\s*\/?\s*(?:script|iframe|object|embed|link|meta|img|svg|form|input|style)\b|on\w+\s*=|\b(?:eval|Function|setTimeout|setInterval|fetch|XMLHttpRequest|document\.cookie|localStorage|sessionStorage)\s*\(|\b(?:curl|wget|powershell|pwsh|cmd\.exe|bash|sh|python|perl|ruby|node|npm|npx|ssh|scp|sudo|chmod|chown|rm\s+-rf|del\s+\/|format\s+[a-z]:|reg\s+add|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM)\b/i,
  },
]

const REPLY_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i
const SUPPORT_PAYMENT_LINK_URL = 'https://buy.stripe.com/7sY3cx5At2v15HX4vdf3a00'
const SERVER_SAFETY_ERROR_KEYS: Record<string, keyof UiText> = {
  address_blocked: 'addressBlocked',
  queue_limit_reached: 'queueLimitReached',
  code_blocked: 'codeBlocked',
  dangerous_content_blocked: 'dangerousContentBlocked',
  file_blocked: 'fileBlocked',
  link_blocked: 'linkBlocked',
  secret_blocked: 'secretBlocked',
}

function getIdleTimeoutMs() {
  const value = new URLSearchParams(location.search).get('idle')
  const seconds = Number(value)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_IDLE_TIMEOUT_MS
}

function normalizeLanguage(language: string) {
  return (language || 'en').toLowerCase().split('-')[0] || 'en'
}

function getTargetLanguage() {
  return normalizeLanguage(navigator.language || 'en')
}

function getCountryName(country: string, targetLanguage: string) {
  const normalizedCountry = country.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(normalizedCountry) || normalizedCountry === 'XX') return ''

  try {
    return new Intl.DisplayNames([targetLanguage], { type: 'region' }).of(normalizedCountry) || normalizedCountry
  } catch {
    return normalizedCountry
  }
}

function inferLanguage(value: string) {
  if (/[\u3040-\u30ff]/.test(value)) return 'ja'
  if (/[\uac00-\ud7af]/.test(value)) return 'ko'
  if (/[\u4e00-\u9fff]/.test(value)) return 'zh'
  if (/[\u0400-\u052f]/.test(value)) return 'ru'
  if (/[\u0600-\u06ff]/.test(value)) return 'ar'
  if (/[\u0900-\u097f]/.test(value)) return 'hi'
  if (/[\u0e00-\u0e7f]/.test(value)) return 'th'
  if (/[\u0590-\u05ff]/.test(value)) return 'he'
  if (/[\u0370-\u03ff]/.test(value)) return 'el'
  return 'en'
}

function isTranslationUnavailable(availability?: TranslatorAvailability) {
  return availability === 'no' || availability === 'unavailable'
}

// Building a detector or a translator is expensive, so each one is created once and shared.
let languageDetectorPromise: Promise<LanguageDetectorLike | null> | null = null
const translatorPromises = new Map<string, Promise<TranslatorLike | null>>()
const translationCache = new Map<string, { text: string; status: TranslationStatus }>()

function getLanguageDetector() {
  if (!languageDetectorPromise) {
    languageDetectorPromise = (async () => {
      const Detector = window.LanguageDetector
      if (!Detector) return null
      const availability = Detector.availability ? await Detector.availability() : 'available'
      if (isTranslationUnavailable(availability)) return null
      return Detector.create()
    })().catch(() => null)
  }
  return languageDetectorPromise
}

function getTranslator(options: TranslatorOptions) {
  const key = `${options.sourceLanguage}>${options.targetLanguage}`
  let translator = translatorPromises.get(key)
  if (!translator) {
    translator = (async () => {
      const Translator = window.Translator
      if (!Translator) return null
      const availability = Translator.availability ? await Translator.availability(options) : 'available'
      if (isTranslationUnavailable(availability)) return null
      return Translator.create(options)
    })().catch(() => null)
    translatorPromises.set(key, translator)
  }
  return translator
}

async function detectLanguage(value: string) {
  if (!window.LanguageDetector) return inferLanguage(value)

  try {
    const detector = await getLanguageDetector()
    if (!detector) return inferLanguage(value)

    const detections = await detector.detect(value)
    const best = detections
      .filter((detection) => detection.detectedLanguage || detection.language)
      .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))[0]
    return normalizeLanguage(best?.detectedLanguage || best?.language || inferLanguage(value))
  } catch {
    return inferLanguage(value)
  }
}

async function computeTranslation(value: string, targetLanguage: string): Promise<{ text: string; status: TranslationStatus }> {
  const sourceLanguage = await detectLanguage(value)
  if (sourceLanguage === targetLanguage) return { text: value, status: 'idle' }

  // Prefer the visitor's language, then use English when that pair is unavailable.
  const candidateLanguages = targetLanguage === 'en' || sourceLanguage === 'en'
    ? [targetLanguage]
    : [targetLanguage, 'en']
  let lastStatus: TranslationStatus = 'failed'

  for (const candidateLanguage of candidateLanguages) {
    try {
      const translator = await getTranslator({ sourceLanguage, targetLanguage: candidateLanguage })
      if (!translator) {
        lastStatus = 'unavailable'
        continue
      }

      const translated = (await translator.translate(value)).trim()
      if (translated) return { text: translated, status: 'translated' }
      lastStatus = 'failed'
    } catch {
      lastStatus = 'failed'
    }
  }

  return { text: value, status: lastStatus }
}

async function translateForDisplay(value: string, targetLanguage: string): Promise<{ text: string; status: TranslationStatus }> {
  if (!window.Translator) return { text: value, status: 'unavailable' }

  // Every new word re-renders the whole list, so the same text must not be translated twice.
  const cacheKey = `${targetLanguage}\n${value}`
  const cached = translationCache.get(cacheKey)
  if (cached) return cached

  // Creating a translator can hang while a model downloads. A timeout keeps one slow word
  // from stalling the rest, and the result is not cached so it can succeed later.
  const result = await Promise.race([
    computeTranslation(value, targetLanguage),
    new Promise<{ text: string; status: TranslationStatus }>((resolve) =>
      setTimeout(() => resolve({ text: value, status: 'failed' }), TRANSLATION_TIMEOUT_MS),
    ),
  ])
  // A failure is usually temporary, so only settled results are remembered.
  if (result.status !== 'failed') {
    if (translationCache.size >= MAX_TRANSLATION_CACHE) {
      const oldestKey = translationCache.keys().next().value
      if (oldestKey !== undefined) translationCache.delete(oldestKey)
    }
    translationCache.set(cacheKey, result)
  }
  return result
}

function getBaseUiText(targetLanguage: string): UiText {
  return targetLanguage === 'ja' ? TEXT_JA : TEXT_EN
}

async function translateUiText(targetLanguage: string): Promise<UiText> {
  if (targetLanguage === 'ja' || targetLanguage === 'en') return getBaseUiText(targetLanguage)

  if (!window.Translator) return TEXT_EN

  try {
    const translator = await getTranslator({ sourceLanguage: 'en', targetLanguage })
    if (!translator) return TEXT_EN

    const entries = await Promise.all(
      Object.entries(TEXT_EN).map(async ([key, value]) => {
        const protectedValue = value.replace(/\{(\w+)\}/g, '__VAR_$1__')
        const translated = (await translator.translate(protectedValue)).trim() || value
        const restored = translated.replace(/__VAR_(\w+)__/g, '{$1}')
        return [key, restored] as const
      }),
    )
    return Object.fromEntries(entries) as UiText
  } catch {
    return TEXT_EN
  }
}

function toSpeechLocale(language: string) {
  const locales: Record<string, string> = {
    en: 'en-US',
    es: 'es-ES',
    fr: 'fr-FR',
    ja: 'ja-JP',
    ko: 'ko-KR',
    ru: 'ru-RU',
    zh: 'zh-CN',
  }
  return locales[language] || navigator.language || 'en-US'
}

function wsUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}/ws`
}

function apiUrl(path: string) {
  return path
}

function getSafetyBlock(value: string) {
  const normalized = value
    .normalize('NFKC')
    .replace(/[\p{Cc}\u200b-\u200f\u2060\ufeff]/gu, '')
    .toLowerCase()
  const compact = normalized.replace(/\s+/g, '')
  return SAFETY_RULES.find((rule) => rule.pattern.test(normalized) || rule.pattern.test(compact))
}

function getServerErrorMessage(code: string | undefined, ui: UiText) {
  const key = code ? SERVER_SAFETY_ERROR_KEYS[code] : undefined
  return key ? ui[key] : ui.serverError
}

function getSpeechRecognition() {
  return window.SpeechRecognition || window.webkitSpeechRecognition
}

// claimedAt records when a tab last took the session. Tabs read each other's localStorage
// with a short delay, so a tab that already lost the session can still write its own record
// once. Comparing claims, instead of trusting the newest write, keeps the takeover stable.
type ActiveTab = {
  id: string
  updatedAt: number
  claimedAt: number
}

function createTabId() {
  try {
    // crypto.randomUUID exists only in secure contexts, so plain http on a LAN address needs a fallback.
    return crypto.randomUUID()
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}

function readActiveTab(): ActiveTab | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACTIVE_TAB_KEY) || 'null') as Partial<ActiveTab> | null
    if (!parsed || typeof parsed.id !== 'string' || !parsed.id || !Number.isFinite(parsed.updatedAt)) return null
    const updatedAt = Number(parsed.updatedAt)
    return {
      id: parsed.id,
      updatedAt,
      claimedAt: Number.isFinite(parsed.claimedAt) ? Number(parsed.claimedAt) : updatedAt,
    }
  } catch {
    return null
  }
}

function writeActiveTab(id: string, claimedAt: number) {
  try {
    localStorage.setItem(ACTIVE_TAB_KEY, JSON.stringify({ id, updatedAt: Date.now(), claimedAt }))
  } catch {
    // Storage can be unavailable. The tab still has to keep working on its own.
  }
}

function clearActiveTab(id: string) {
  try {
    if (readActiveTab()?.id === id) localStorage.removeItem(ACTIVE_TAB_KEY)
  } catch {
    // Storage can be unavailable.
  }
}

function keepKnownWords<Value>(entries: Record<string, Value>, knownIds: Set<string>) {
  const kept = Object.entries(entries).filter(([wordId]) => knownIds.has(wordId))
  if (kept.length === Object.keys(entries).length) return entries
  return Object.fromEntries(kept) as Record<string, Value>
}

function isActiveTabStale() {
  const activeTab = readActiveTab()
  if (!activeTab) return true
  // A clock change must not keep the session locked forever.
  return Math.abs(Date.now() - activeTab.updatedAt) > ACTIVE_TAB_STALE_MS
}

function App() {
  const [words, setWords] = useState<BridgeWord[]>([])
  const [displayWords, setDisplayWords] = useState<DisplayWord[]>([])
  const [text, setText] = useState('')
  const [connected, setConnected] = useState(false)
  const [paused, setPaused] = useState(false)
  const [secondaryTab, setSecondaryTab] = useState(false)
  const [maintenance, setMaintenance] = useState(false)
  const [error, setError] = useState('')
  const [displayError, setDisplayError] = useState('')
  const [accepted, setAccepted] = useState(() => localStorage.getItem('a-word-to-someone.accepted') === 'yes')
  const [listening, setListening] = useState(false)
  const [showOriginalByWord, setShowOriginalByWord] = useState<Record<string, boolean>>({})
  const [voicePlayback, setVoicePlayback] = useState(false)
  const [senderLikes, setSenderLikes] = useState(0)
  const [likeBurstKey, setLikeBurstKey] = useState(0)
  const [feedbackByWord, setFeedbackByWord] = useState<Record<string, 'like' | 'ban'>>({})
  const [signedIn, setSignedIn] = useState(false)
  const [loginStatus, setLoginStatus] = useState('')
  const [authPending, setAuthPending] = useState(false)
  const [dialog, setDialog] = useState<'privacy' | 'comment' | 'support' | 'login' | null>(null)
  const [policyParagraphs, setPolicyParagraphs] = useState<string[]>([])
  const [commentText, setCommentText] = useState('')
  const [commentStatus, setCommentStatus] = useState('')
  const [commentSending, setCommentSending] = useState(false)
  const [paymentCommentText, setPaymentCommentText] = useState('')
  const [paymentReplyEmail, setPaymentReplyEmail] = useState('')
  const [paymentCommentStatus, setPaymentCommentStatus] = useState('')
  const [paymentCommentSending, setPaymentCommentSending] = useState(false)
  const [ui, setUi] = useState<UiText>(() => getBaseUiText(getTargetLanguage()))
  const socketRef = useRef<WebSocket | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const spokenIdsRef = useRef(new Set<string>())
  const prevVoicePlaybackRef = useRef(voicePlayback)
  const idleTimerRef = useRef<number | null>(null)
  const reconnectTimerRef = useRef<number | null>(null)
  const reconnectDelayRef = useRef(RECONNECT_BASE_MS)
  const pausedRef = useRef(paused)
  const secondaryTabRef = useRef(secondaryTab)
  const maintenanceRef = useRef(maintenance)
  const acceptedRef = useRef(accepted)
  const pendingFeedbackRef = useRef<{ wordId: string; action: 'like' | 'ban' } | null>(null)
  const senderLikesRef = useRef(0)
  const senderLikesInitializedRef = useRef(false)
  const tabIdRef = useRef(createTabId())
  const releasedRef = useRef(false)
  const claimedAtRef = useRef(0)

  const targetLanguage = useMemo(getTargetLanguage, [])
  const speechRecognitionAvailable = Boolean(getSpeechRecognition())
  const speechSynthesisAvailable = 'speechSynthesis' in window
  const safetyBlock = getSafetyBlock(text)
  const hasWords = displayWords.length > 0
  const inactive = paused || secondaryTab || maintenance || !accepted

  useEffect(() => {
    document.documentElement.lang = targetLanguage
  }, [targetLanguage])

  // The sign-in flow reports failure by redirecting back with a marker. It is removed from
  // the address bar so a later reload does not show the message again.
  useEffect(() => {
    const outcome = new URLSearchParams(location.search).get('login')
    if (outcome !== 'failed' && outcome !== 'denied') return
    if (outcome === 'failed') {
      setLoginStatus(ui.loginFailed)
      setDialog('login')
    }
    const cleaned = new URL(location.href)
    cleaned.searchParams.delete('login')
    history.replaceState(null, '', cleaned.pathname + cleaned.search + cleaned.hash)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  useEffect(() => {
    secondaryTabRef.current = secondaryTab
  }, [secondaryTab])

  useEffect(() => {
    maintenanceRef.current = maintenance
  }, [maintenance])

  useEffect(() => {
    acceptedRef.current = accepted
  }, [accepted])

  useEffect(() => {
    let cancelled = false
    setUi(getBaseUiText(targetLanguage))

    if (targetLanguage === 'ja' || targetLanguage === 'en') return undefined

    void translateUiText(targetLanguage).then((nextUi) => {
      if (!cancelled) setUi(nextUi)
    })

    return () => {
      cancelled = true
    }
  }, [targetLanguage])

  function clearReconnectTimer() {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
  }

  function clearIdleTimer() {
    if (idleTimerRef.current) {
      window.clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
  }

  // True when this tab's own claim is at least as recent as the stored one, which means the
  // stored record was written from another tab's outdated view and must not be obeyed.
  function outranksActiveTab(activeTab: ActiveTab | null) {
    if (!activeTab || activeTab.id === tabIdRef.current) return true
    return activeTab.claimedAt < claimedAtRef.current
  }

  function disconnect() {
    // A deliberate reconnect after this should not inherit the backoff of a failing socket.
    reconnectDelayRef.current = RECONNECT_BASE_MS
    clearReconnectTimer()
    const socket = socketRef.current
    // Detaching first makes the pending close event of this socket a no-op.
    socketRef.current = null
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close()
    setConnected(false)
  }

  function pauseForIdle() {
    pausedRef.current = true
    setPaused(true)
    clearIdleTimer()
    disconnect()
  }

  function scheduleIdleTimer() {
    clearIdleTimer()
    if (!acceptedRef.current || pausedRef.current || secondaryTabRef.current || maintenanceRef.current) return
    idleTimerRef.current = window.setTimeout(pauseForIdle, getIdleTimeoutMs())
  }

  function resetIdleTimer() {
    if (!acceptedRef.current || pausedRef.current || secondaryTabRef.current || maintenanceRef.current) return
    scheduleIdleTimer()
  }

  function syncSenderLikes(nextLikes: number) {
    const normalizedLikes = Math.max(0, Number(nextLikes) || 0)
    if (senderLikesInitializedRef.current && normalizedLikes > senderLikesRef.current) {
      setLikeBurstKey((current) => current + 1)
    }
    senderLikesInitializedRef.current = true
    senderLikesRef.current = normalizedLikes
    setSenderLikes(normalizedLikes)
  }

  function handleSocketMessage(event: MessageEvent) {
    let payload: ServerPayload
    try {
      const parsed = JSON.parse(String(event.data))
      if (!parsed || typeof parsed !== 'object' || !('type' in parsed)) return
      payload = parsed as ServerPayload
    } catch {
      return
    }
    if (payload.type === 'state') {
      // Presence/state snapshots only refresh profile. Received words stay local.
      syncSenderLikes(payload.profile.likes)
      setSignedIn(Boolean(payload.profile.account))
    }
    if (payload.type === 'session') {
      // The server ends a session on sign-out, or when it has expired under an open socket.
      setSignedIn(payload.account)
    }
    if (payload.type === 'word') {
      setWords((current) =>
        current.some((word) => word.id === payload.word.id)
          ? current
          : [...current, payload.word].slice(-MAX_LOCAL_WORDS),
      )
    }
    if (payload.type === 'posted') {
      syncSenderLikes(payload.profile.likes)
    }
    if (payload.type === 'feedback') {
      pendingFeedbackRef.current = null
      setFeedbackByWord((current) => ({ ...current, [payload.wordId]: payload.action }))
    }
    if (payload.type === 'maintenance') {
      maintenanceRef.current = true
      setMaintenance(true)
      clearIdleTimer()
      disconnect()
      setWords([])
      setDisplayWords([])
      setShowOriginalByWord({})
      setFeedbackByWord({})
    }
    if (payload.type === 'error') {
      setError(getServerErrorMessage(payload.code, ui))
      if (
        pendingFeedbackRef.current &&
        (payload.code === 'feedback_expired' ||
          payload.code === 'feedback_already_sent' ||
          payload.code === 'ban_limit_reached' ||
          payload.code === 'ban_sender_already_reported')
      ) {
        const failedWordId = pendingFeedbackRef.current.wordId
        pendingFeedbackRef.current = null
        if (payload.code !== 'feedback_already_sent') {
          setFeedbackByWord((current) => {
            const next = { ...current }
            delete next[failedWordId]
            return next
          })
        }
      }
    }
  }

  function connect() {
    if (!acceptedRef.current || secondaryTabRef.current || pausedRef.current || maintenanceRef.current) return
    const current = socketRef.current
    if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) return

    clearReconnectTimer()
    const socket = new WebSocket(wsUrl())
    socketRef.current = socket

    socket.addEventListener('open', () => {
      // A socket replaced by disconnect() or a newer connect() must not be kept open.
      if (socketRef.current !== socket) {
        socket.close()
        return
      }
      reconnectDelayRef.current = RECONNECT_BASE_MS
      setConnected(true)
      setError('')
      socket.send(JSON.stringify({ type: 'presence', active: true }))
    })

    socket.addEventListener('close', (event) => {
      // Only the socket the app is currently using may change the connection state.
      if (socketRef.current !== socket) return
      socketRef.current = null
      setConnected(false)
      if (
        event.code === 1012 ||
        !acceptedRef.current ||
        pausedRef.current ||
        secondaryTabRef.current ||
        maintenanceRef.current
      ) {
        return
      }
      // Spread the retries out so many tabs do not return at the same instant.
      const delay = reconnectDelayRef.current * (0.75 + Math.random() * 0.5)
      reconnectDelayRef.current = Math.min(reconnectDelayRef.current * 2, RECONNECT_MAX_MS)
      reconnectTimerRef.current = window.setTimeout(() => {
        reconnectTimerRef.current = null
        connect()
      }, delay)
    })

    socket.addEventListener('message', (event) => {
      if (socketRef.current !== socket) return
      handleSocketMessage(event)
    })
  }

  function becomePrimaryTab() {
    // Every promotion is a fresh claim, so it outranks whatever the other tabs hold.
    claimedAtRef.current = Date.now()
    writeActiveTab(tabIdRef.current, claimedAtRef.current)
    secondaryTabRef.current = false
    pausedRef.current = false
    setSecondaryTab(false)
    setPaused(false)
    if (!acceptedRef.current) return
    connect()
    scheduleIdleTimer()
  }

  function becomeSecondaryTab() {
    if (secondaryTabRef.current) return
    secondaryTabRef.current = true
    pausedRef.current = false
    setSecondaryTab(true)
    setPaused(false)
    clearIdleTimer()
    disconnect()
  }

  function claimTabIfFree() {
    if (isActiveTabStale() || readActiveTab()?.id === tabIdRef.current) {
      becomePrimaryTab()
    } else {
      becomeSecondaryTab()
    }
  }

  useEffect(() => {
    const tabId = tabIdRef.current

    claimTabIfFree()

    const heartbeat = window.setInterval(() => {
      // A tab that already released the session must not claim it back while unloading.
      if (releasedRef.current) return
      const activeTab = readActiveTab()
      const ownsSession = !activeTab || activeTab.id === tabId

      if (!secondaryTabRef.current) {
        // Keep ownership while idle-paused so another tab does not steal the session.
        if (ownsSession || isActiveTabStale() || outranksActiveTab(activeTab)) {
          writeActiveTab(tabId, claimedAtRef.current)
        } else {
          // A storage event can be missed while the tab is frozen, so verify ownership here too.
          becomeSecondaryTab()
        }
        return
      }

      if (ownsSession || isActiveTabStale()) becomePrimaryTab()
    }, HEARTBEAT_MS)

    function onStorage(event: StorageEvent) {
      if (event.key !== ACTIVE_TAB_KEY) return
      const activeTab = readActiveTab()
      if (activeTab && activeTab.id !== tabId) {
        if (!outranksActiveTab(activeTab)) {
          becomeSecondaryTab()
        } else if (!secondaryTabRef.current) {
          // The other tab refreshed an older claim, so restate this tab's newer one.
          writeActiveTab(tabId, claimedAtRef.current)
        }
        return
      }
      // The other tab released the session, so this tab can resume receiving right away.
      if (secondaryTabRef.current && !releasedRef.current) becomePrimaryTab()
    }

    function onPageHide() {
      // Closing or reloading a tab never unmounts React, so release the session here.
      releasedRef.current = true
      clearActiveTab(tabId)
    }

    function onPageShow(event: PageTransitionEvent) {
      releasedRef.current = false
      // Restored from the back/forward cache: the released session has to be claimed again.
      if (event.persisted) claimTabIfFree()
    }

    window.addEventListener('storage', onStorage)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.clearInterval(heartbeat)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      clearIdleTimer()
      clearReconnectTimer()
      disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const tabId = tabIdRef.current
    return () => {
      clearActiveTab(tabId)
    }
  }, [])

  useEffect(() => {
    const wakeEvents = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'] as const

    function onActivity() {
      resetIdleTimer()
    }

    for (const eventName of wakeEvents) {
      window.addEventListener(eventName, onActivity, { passive: true })
    }

    function onVisibilityChange() {
      if (!document.hidden) resetIdleTimer()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      for (const eventName of wakeEvents) {
        window.removeEventListener(eventName, onActivity)
      }
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    let cancelled = false

    // A word is shown the moment it arrives, in its original text. Waiting for the browser's
    // translator would leave the screen empty whenever a model is slow, downloading or
    // unavailable, which is far worse than showing text that has not been translated yet.
    setDisplayWords((current) =>
      words.map((word) => {
        const shown = current.find((item) => item.id === word.id)
        return shown && shown.text === word.text
          ? { ...word, displayText: shown.displayText, translationStatus: shown.translationStatus }
          : { ...word, displayText: word.text, translationStatus: 'idle' }
      }),
    )

    async function translatePending() {
      for (const word of words) {
        const translated = await translateForDisplay(word.text, targetLanguage)
        if (cancelled) return
        if (translated.status !== 'translated') continue
        setDisplayWords((current) =>
          current.map((item) =>
            item.id === word.id
              ? { ...item, displayText: translated.text, translationStatus: translated.status }
              : item,
          ),
        )
      }
    }

    void translatePending()

    return () => {
      cancelled = true
    }
  }, [targetLanguage, words])

 useEffect(() => {
   let cancelled = false

   async function updateDisplayError() {
      if (!error) {
        if (!cancelled) setDisplayError('')
        return
      }

      const translated = await translateForDisplay(error, targetLanguage)
      if (!cancelled) setDisplayError(translated.text)
    }

    updateDisplayError()

    return () => {
      cancelled = true
    }
 }, [error, targetLanguage])

  useEffect(() => {
    let cancelled = false
    const source = targetLanguage === 'ja' ? CURRENT_PRIVACY_POLICY_JA : CURRENT_PRIVACY_POLICY_EN

    async function updatePolicy() {
      if (dialog !== 'privacy') return
      if (targetLanguage === 'ja' || targetLanguage === 'en') {
        setPolicyParagraphs(source)
        return
      }
      const translated = await Promise.all(
        CURRENT_PRIVACY_POLICY_EN.map(async (paragraph) => (await translateForDisplay(paragraph, targetLanguage)).text),
      )
      if (!cancelled) setPolicyParagraphs(translated)
    }

    void updatePolicy()
    return () => {
      cancelled = true
    }
  }, [dialog, targetLanguage])

  useEffect(() => {
    if (!voicePlayback || !speechSynthesisAvailable) {
      prevVoicePlaybackRef.current = voicePlayback
      return
    }

    if (!prevVoicePlaybackRef.current) {
      for (const word of displayWords) {
        spokenIdsRef.current.add(word.id)
      }
      prevVoicePlaybackRef.current = true
      return
    }

    for (const word of displayWords) {
      if (spokenIdsRef.current.has(word.id)) continue
      spokenIdsRef.current.add(word.id)
      const utterance = new SpeechSynthesisUtterance(word.displayText)
      utterance.lang = toSpeechLocale(targetLanguage)
      window.speechSynthesis.speak(utterance)
    }
  }, [displayWords, speechSynthesisAvailable, targetLanguage, voicePlayback])

  useEffect(() => {
    const activeIds = new Set(words.map((word) => word.id))
    for (const id of spokenIdsRef.current) {
      if (!activeIds.has(id)) spokenIdsRef.current.delete(id)
    }
    // Words drop off the end of the list, so their per-word state has to go with them.
    setFeedbackByWord((current) => keepKnownWords(current, activeIds))
    setShowOriginalByWord((current) => keepKnownWords(current, activeIds))
  }, [words])

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = '0px'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 300)}px`
  }, [text])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && dialog) {
        setDialog(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dialog])

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop()
    }
  }, [])

  function acceptNotice() {
    localStorage.setItem('a-word-to-someone.accepted', 'yes')
    acceptedRef.current = true
    setAccepted(true)
    if (!secondaryTabRef.current && !pausedRef.current && !maintenanceRef.current) {
      claimTabIfFree()
    }
  }

  function continueBridge() {
    setWords([])
    setDisplayWords([])
    setFeedbackByWord({})
    setShowOriginalByWord({})
    claimTabIfFree()
  }

  function updateText(value: string) {
    setText(value)
    const block = getSafetyBlock(value)
    if (block) {
      setError(ui[block.messageKey])
    } else if (SAFETY_RULES.some((rule) => ui[rule.messageKey] === error)) {
      setError('')
    }
  }

  function toggleListening() {
    if (!speechRecognitionAvailable) {
      setError(ui.voiceInputUnsupported)
      return
    }

    if (listening) {
      recognitionRef.current?.stop()
      setListening(false)
      return
    }

    const Recognition = getSpeechRecognition()
    if (!Recognition) return

    const recognition = new Recognition()
    recognition.lang = toSpeechLocale(targetLanguage)
    recognition.interimResults = true
    recognition.continuous = true
    recognition.onresult = (event) => {
      let transcript = ''
      for (let index = 0; index < event.results.length; index += 1) {
        transcript += event.results[index][0].transcript
      }
      updateText(transcript.trim().slice(0, 220))
    }
    recognition.onend = () => setListening(false)
    recognition.onerror = () => {
      setListening(false)
      setError(ui.voiceInputStopped)
    }
    recognitionRef.current = recognition
    setListening(true)
    try {
      recognition.start()
    } catch {
      setListening(false)
      setError(ui.voiceInputStopped)
    }
  }

  function sendCurrentWord() {
    if (inactive) return
    const cleanText = text.trim()
    const block = getSafetyBlock(cleanText)
    if (block) {
      setError(ui[block.messageKey])
      return
    }
    if (!cleanText || socketRef.current?.readyState !== WebSocket.OPEN) return
    socketRef.current.send(
      JSON.stringify({
        type: 'post',
        text: cleanText,
      }),
    )
    setText('')
    setError('')
    resetIdleTimer()
  }

  // Sign-out and account deletion clear the cookie server-side, so the page is reloaded to
  // drop every trace of the session from this tab, including the open socket.
  async function submitAuthAction(path: string) {
    if (authPending) return
    setAuthPending(true)
    setLoginStatus('')
    try {
      const response = await fetch(apiUrl(path), { method: 'POST', credentials: 'same-origin' })
      if (!response.ok) throw new Error(ui.serverError)
      location.assign('/')
    } catch {
      setLoginStatus(ui.serverError)
      setAuthPending(false)
    }
  }

  async function submitSignOut() {
    await submitAuthAction('/auth/logout')
  }

  async function submitAccountDelete() {
    if (!window.confirm(ui.loginDeleteConfirm)) return
    await submitAuthAction('/auth/account/delete')
  }

  function sendFeedback(wordId: string, action: 'like' | 'ban') {
    if (inactive || socketRef.current?.readyState !== WebSocket.OPEN || feedbackByWord[wordId]) return
    const targetWord = words.find((word) => word.id === wordId)
    if (!targetWord) return
    if (action === 'like' && !targetWord.likeAvailable) return
    if (action === 'ban' && !window.confirm(ui.banConfirm)) return
    pendingFeedbackRef.current = { wordId, action }
    setFeedbackByWord((current) => ({ ...current, [wordId]: action }))
    socketRef.current.send(JSON.stringify({ type: 'feedback', wordId, action }))
  }

  async function submitComment(event: FormEvent) {
    event.preventDefault()
    const cleanText = commentText.trim()
    const block = getSafetyBlock(cleanText)
    if (block) {
      setCommentStatus(ui[block.messageKey])
      return
    }
    if (!cleanText || commentSending) return

    setCommentSending(true)
    setCommentStatus('')
    try {
      const response = await fetch(apiUrl('/api/comment'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: cleanText }),
      })
      const payload = (await response.json().catch(() => null)) as { code?: string } | null
      if (!response.ok) {
        throw new Error(getServerErrorMessage(payload?.code, ui))
      }
      setCommentText('')
      setCommentStatus(ui.commentSent)
    } catch {
      setCommentStatus(ui.commentSendFailed)
    } finally {
      setCommentSending(false)
    }
  }

  async function submitPaymentComment(event: FormEvent) {
    event.preventDefault()
    const cleanText = paymentCommentText.trim()
    const replyEmail = paymentReplyEmail.trim().toLowerCase()
    const block = getSafetyBlock(cleanText)
    if (block) {
      setPaymentCommentStatus(ui[block.messageKey])
      return
    }
    if (replyEmail && !REPLY_EMAIL_PATTERN.test(replyEmail)) {
      setPaymentCommentStatus(ui.replyEmailInvalid)
      return
    }
    if (!cleanText || paymentCommentSending) return

    setPaymentCommentSending(true)
    setPaymentCommentStatus('')
    try {
      const response = await fetch(apiUrl('/api/payment-comment'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: cleanText, replyEmail }),
      })
      const payload = (await response.json().catch(() => null)) as { code?: string } | null
      if (!response.ok) {
        throw new Error(getServerErrorMessage(payload?.code, ui))
      }
      setPaymentCommentText('')
      setPaymentReplyEmail('')
      setPaymentCommentStatus(ui.paymentCommentSent)
    } catch {
      setPaymentCommentStatus(ui.paymentCommentSendFailed)
    } finally {
      setPaymentCommentSending(false)
    }
  }

 function submit(event: FormEvent) {
    event.preventDefault()
    sendCurrentWord()
  }

  return (
    <main
      className="app-shell"
      onCopy={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) event.preventDefault()
      }}
      onCut={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) event.preventDefault()
      }}
      onContextMenu={(event) => {
        if ((event.target as HTMLElement).closest('.word-stream')) event.preventDefault()
      }}
    >
      {!accepted && (
        <section className="notice" aria-labelledby="notice-title">
          <div>
            <p className="eyebrow">{ui.noticeEyebrow}</p>
            <h1 id="notice-title">{ui.beforeUse}</h1>
            <p>{ui.appNotice}</p>
          </div>
          <button type="button" onClick={acceptNotice}>
            {ui.start}
          </button>
        </section>
      )}

      {paused && (
        <section className="idle-modal" aria-labelledby="idle-title" role="dialog" aria-modal="true">
          <div>
            <p className="eyebrow">{ui.idleEyebrow}</p>
            <h2 id="idle-title">{ui.idleTitle}</h2>
            <p>{ui.idleBody}</p>
            <button type="button" onClick={continueBridge} autoFocus>
              {ui.continue}
            </button>
          </div>
        </section>
      )}

      {secondaryTab && (
        <section className="idle-modal" aria-labelledby="duplicate-title" role="dialog" aria-modal="true">
          <div>
            <p className="eyebrow">{ui.duplicateEyebrow}</p>
            <h2 id="duplicate-title">{ui.duplicateTitle}</h2>
            <p>{ui.duplicateBody}</p>
            <button type="button" onClick={becomePrimaryTab} autoFocus>
              {ui.takeOver}
            </button>
          </div>
        </section>
      )}

      {maintenance && (
        <section className="idle-modal" aria-labelledby="maintenance-title" role="dialog" aria-modal="true">
          <div>
            <p className="eyebrow">{ui.maintenanceEyebrow}</p>
            <h2 id="maintenance-title">{ui.maintenanceTitle}</h2>
            <p>{ui.maintenanceBody}</p>
            <button type="button" onClick={() => location.reload()}>
              {ui.maintenanceRetry}
            </button>
          </div>
        </section>
      )}

      {dialog === 'login' && (
        <section className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="login-title">
          <div className="dialog-panel login-panel">
            <header className="dialog-header">
              <h2 id="login-title">{ui.loginTitle}</h2>
              <button className="dialog-close" type="button" onClick={() => setDialog(null)} aria-label={ui.close}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </header>
            <p className="login-copy">{ui.loginWhy}</p>
            <p className="login-copy">{ui.loginProvider}</p>
            <p className="comment-disclosure">{ui.loginNoData}</p>
            {loginStatus && <p className="comment-status">{loginStatus}</p>}
            {signedIn ? (
              <>
                <button className="dialog-submit" type="button" disabled={authPending} onClick={() => void submitSignOut()}>
                  {authPending ? ui.sending : ui.signOut}
                </button>
                <button className="login-delete" type="button" disabled={authPending} onClick={() => void submitAccountDelete()}>
                  {ui.loginDeleteAccount}
                </button>
              </>
            ) : (
              // A plain navigation, not a form: form-action in the CSP would block a POST.
              <a className="dialog-submit login-google" href="/auth/google/start">
                {ui.loginWithGoogle}
              </a>
            )}
          </div>
        </section>
      )}

      {dialog === 'privacy' && (
        <section className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="privacy-title">
          <div className="dialog-panel privacy-panel">
            <header className="dialog-header">
              <h2 id="privacy-title">{ui.privacyTitle}</h2>
              <button className="dialog-close" type="button" onClick={() => setDialog(null)} aria-label={ui.close}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </header>
            <div className="privacy-copy">
              {(policyParagraphs.length
                ? policyParagraphs
                : targetLanguage === 'ja'
                  ? CURRENT_PRIVACY_POLICY_JA
                  : CURRENT_PRIVACY_POLICY_EN
              ).map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </div>
        </section>
      )}

      {dialog === 'comment' && (
        <section className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="comment-title">
          <form className="dialog-panel comment-panel" onSubmit={submitComment}>
            <header className="dialog-header">
              <h2 id="comment-title">{ui.commentTitle}</h2>
              <button className="dialog-close" type="button" onClick={() => setDialog(null)} aria-label={ui.close}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </header>
            <textarea
              className="comment-input"
              value={commentText}
              maxLength={MAX_COMMENT_LENGTH}
              placeholder={ui.commentPlaceholder}
              onChange={(event) => {
                setCommentText(event.target.value)
                setCommentStatus('')
              }}
            />
              <p className="comment-disclosure">{ui.commentDisclosure}</p>
            {commentStatus && <p className="comment-status">{commentStatus}</p>}
            <button className="dialog-submit" type="submit" disabled={!commentText.trim() || commentSending}>
              {commentSending ? ui.sending : ui.send}
            </button>
          </form>
        </section>
      )}

      {dialog === 'support' && (
        <section className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="support-title">
          <form className="dialog-panel comment-panel support-panel" onSubmit={submitPaymentComment}>
            <header className="dialog-header">
              <h2 id="support-title">{ui.supportTitle}</h2>
              <button className="dialog-close" type="button" onClick={() => setDialog(null)} aria-label={ui.close}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </header>
            <p className="support-copy">{ui.supportCopy}</p>
            <p className="support-note">{ui.supportNote}</p>
            <a className="support-payment-link" href={SUPPORT_PAYMENT_LINK_URL} target="_blank" rel="noreferrer">
              <HeartHandshake aria-hidden="true" />
              {ui.supportPay}
            </a>
            <div className="support-message-section">
              <div>
                <h3>{ui.supportMessageTitle}</h3>
                <p>{ui.supportMessageBody}</p>
              </div>
            <textarea
              className="comment-input"
              value={paymentCommentText}
              maxLength={MAX_COMMENT_LENGTH}
              placeholder={ui.supportMessagePlaceholder}
              onChange={(event) => { setPaymentCommentText(event.target.value); setPaymentCommentStatus('') }}
            />
            <label className="reply-email-label" htmlFor="payment-reply-email">{ui.replyEmailLabel}</label>
            <input
              className="reply-email-input"
              id="payment-reply-email"
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={254}
              value={paymentReplyEmail}
              placeholder="name@example.com"
              onChange={(event) => { setPaymentReplyEmail(event.target.value); setPaymentCommentStatus('') }}
            />
            <p className="comment-disclosure">{ui.supportDisclosure}</p>
            {paymentCommentStatus && <p className="comment-status">{paymentCommentStatus}</p>}
            <button className="dialog-submit" type="submit" disabled={!paymentCommentText.trim() || paymentCommentSending}>
              {paymentCommentSending ? ui.sending : ui.send}
            </button>
            </div>
          </form>
        </section>
      )}

     <header className="topbar">
        <div>
          <p className="brand">A Word to Someone</p>
          <p className="tagline">{ui.tagline}</p>
        </div>
        <div className="top-right">
          {/* Only an account can hold hearts, so the counter is meaningless when signed out. */}
          {signedIn && (
            <div className="sender-likes" title={ui.senderLikesTitle}>
              <span className={likeBurstKey ? 'sender-likes-content is-bursting' : 'sender-likes-content'} key={likeBurstKey}>
                <span className="sender-heart" aria-hidden="true" /> {senderLikes}
              </span>
            </div>
          )}
          <div className="top-actions" aria-label={ui.controlsLabel}>
            <button
              className={signedIn ? 'top-icon login-icon active' : 'top-icon login-icon'}
              type="button"
              onClick={() => setDialog('login')}
              title={signedIn ? ui.signedInLabel : ui.signIn}
              aria-label={signedIn ? ui.signedInLabel : ui.signIn}
            >
              {signedIn ? <UserRound aria-hidden="true" /> : <LogIn aria-hidden="true" />}
            </button>
            <button className="top-icon privacy-icon" type="button" onClick={() => setDialog('privacy')} title={ui.privacyButton} aria-label={ui.privacyButton}>
              <ShieldCheck aria-hidden="true" />
            </button>
            <button className="top-icon comment-icon" type="button" onClick={() => setDialog('comment')} title={ui.commentButton} aria-label={ui.commentButton}>
              <Mail aria-hidden="true" />
            </button>
            <button className="top-icon support-icon" type="button" onClick={() => setDialog('support')} title={ui.supportButton} aria-label={ui.supportButton}>
              <HeartHandshake aria-hidden="true" />
            </button>
            <button
              className={voicePlayback ? 'top-icon active' : 'top-icon'}
              type="button"
              disabled={!speechSynthesisAvailable}
              onClick={() => setVoicePlayback((value) => !value)}
              title={voicePlayback ? ui.autoVoiceOn : ui.autoVoiceOff}
              aria-pressed={voicePlayback}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
                <path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <section className="stage" aria-label={ui.receivedWords} aria-live="polite" aria-relevant="additions text">
        {hasWords ? (
          <div className="word-stream">
            {displayWords.map((word) => {
              const canShowOriginal = word.translationStatus === 'translated' && word.displayText !== word.text
              const showOriginal = Boolean(showOriginalByWord[word.id])
              const countryName = getCountryName(word.country, targetLanguage)

              return (
                <article className="word-item" key={word.id} tabIndex={-1} aria-label={ui.receivedWords}>
                  <div className="word-body">
                    <p className="word-text">{showOriginal ? word.text : word.displayText}</p>
                    <div className="word-meta">
                      {countryName && <span>{ui.sentFrom.replace('{country}', countryName)}</span>}
                      {canShowOriginal && (
                        <button
                          className="word-original-toggle"
                          type="button"
                          onClick={() => setShowOriginalByWord((current) => ({ ...current, [word.id]: !showOriginal }))}
                          aria-pressed={showOriginal}
                        >
                          {showOriginal ? ui.showTranslation : ui.showOriginal}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="word-feedback" aria-label={ui.feedbackLabel}>
                  {/* Hearts can only land on an account, so the button appears only when
                      the sender was signed in. The server enforces the same rule. */}
                  {word.likeAvailable && (
                    <button
                      className={feedbackByWord[word.id] === 'like' ? 'feedback-button selected' : 'feedback-button'}
                      type="button"
                      disabled={inactive || !connected || Boolean(feedbackByWord[word.id])}
                      onClick={() => sendFeedback(word.id, 'like')}
                      title={feedbackByWord[word.id] === 'like' ? ui.likeSent : ui.like}
                      aria-label={feedbackByWord[word.id] === 'like' ? ui.likeSent : ui.like}
                    >
                      <Heart className="feedback-heart" aria-hidden="true" fill="currentColor" />
                    </button>
                  )}
                  <button
                    className={feedbackByWord[word.id] === 'ban' ? 'feedback-button selected danger' : 'feedback-button danger'}
                    type="button"
                    disabled={inactive || !connected || Boolean(feedbackByWord[word.id])}
                    onClick={() => sendFeedback(word.id, 'ban')}
                  >
                    {feedbackByWord[word.id] === 'ban' ? ui.banSent : ui.ban}
                  </button>
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <div className="empty-state">
            <h1>{ui.emptyTitle}</h1>
          </div>
        )}
      </section>

      <form className="composer" onSubmit={submit} aria-label={ui.composerLabel}>
        <div className="composer-main">
          <textarea
            ref={textareaRef}
            id="word-input"
            maxLength={220}
            value={text}
            placeholder={inactive ? ui.inputPaused : ui.inputPlaceholder}
            rows={1}
            disabled={inactive}
            onChange={(event) => updateText(event.target.value)}
            onKeyDown={(event) => {
              const isTouchDevice =
                typeof window !== 'undefined' &&
                ('ontouchstart' in window || navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches)

              if (isTouchDevice) return

              if (event.key === 'Enter') {
                if (event.nativeEvent.isComposing) return
                if (event.shiftKey) return

                event.preventDefault()
                if (!inactive && connected && text.trim() && !safetyBlock) {
                  sendCurrentWord()
                }
              }
            }}
          />
          <button
            className={listening ? 'icon-button mic-button active listening' : 'icon-button mic-button'}
            type="button"
            disabled={inactive || !speechRecognitionAvailable}
            onClick={toggleListening}
            title={
              speechRecognitionAvailable
                ? listening
                  ? ui.voiceListening
                  : ui.voiceStart
                : ui.voiceInputUnsupported
            }
            aria-label={
              speechRecognitionAvailable
                ? listening
                  ? ui.voiceListening
                  : ui.voiceStart
                : ui.voiceInputUnsupported
            }
            aria-pressed={listening}
          >
            <span className={listening ? 'stop-glyph' : 'mic-glyph'} aria-hidden="true" />
            <span className="mic-live-dot" aria-hidden="true" />
          </button>
          <button
            className="send-button"
            type="submit"
            disabled={inactive || !connected || !text.trim() || Boolean(safetyBlock)}
            aria-label={ui.send}
            title={ui.send}
          >
            <svg className="send-arrow" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        </div>
        {(displayError || (!inactive && !connected)) && (
          <div className="composer-footer" role="status" aria-live="polite">
            {displayError ? (
              <span className="error">{displayError}</span>
            ) : (
              <span>{ui.statusConnecting}</span>
            )}
          </div>
        )}
      </form>
    </main>
  )
}

export default App
