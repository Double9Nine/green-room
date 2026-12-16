import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AudioModule, RecordingPresets, useAudioPlayer, useAudioRecorder } from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import * as ImagePicker from "expo-image-picker";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { ChatVenueFinderModal } from "@/components/ChatVenueFinderModal";
import { MATCH_SPORTS } from "@/constants/matchSports";
import type { VenueSharePayload } from "@/constants/nearbyVenues";
import { CONVERSATIONS_STORAGE_KEY } from "@/lib/conversationsStorage";
import { convertVoiceToText } from "@/lib/convertVoiceToText";
import { incrementUnreadPrivate } from "@/lib/notificationStore";
import { supabase } from '@/lib/supabase';
import { getCurrentUser } from "../lib/getCurrentUser";

const DARK_GREEN = "#052e16";
const ACCENT_GREEN = "#15803d";
const GOLD = "#d4af37";
const MAX_VOICE_SEC = 60;
const CANCEL_DRAG_DY = -50;
const HOLD_VIBRATE_PATTERN = [0, 30, 20, 30] as const;
type MessageType =
  | "text"
  | "photo"
  | "image"
  | "location"
  | "voice"
  | "venue"
  | "sharedEvent";

type ChatMessage = {
  id: string;
  sent: boolean;
  type: MessageType;
  createdAt: number;
  recalled?: boolean;
  text?: string;
  imageUri?: string;
  locationLabel?: string;
  voiceDurationSec?: number;
  voiceUri?: string;
  isConvertedTranscript?: boolean;
  convertedFromMessageId?: string;
  venueName?: string;
  venueArea?: string;
  venueCourts?: number;
  venuePrice?: string;
  venueRating?: string;
  venueAvailable?: string;
  venueUrl?: string;
  sharedEventId?: number;
  sharedEventTitle?: string;
  sharedEventSport?: string;
  sharedEventLocation?: string;
  sharedEventTime?: string;
  sharedEventSpots?: number;
  sharedEventMaxSpots?: number;
  sharedEventData?: string;
};

type SheetAction = {
  key: "recall" | "delete" | "convert";
  label: string;
  tone: "destructive" | "primary" | "default";
};

type PlayerRouteParams = {
  playerId: string;
  playerName: string;
  playerAge: string;
  playerLocation: string;
  playerSkill: string;
  playerPurpose: string;
  sportEmoji: string;
  isOrganizerChat: boolean;
  eventId: string;
};

function buildPlayerParams(
  params: Record<string, string | string[] | undefined>
): PlayerRouteParams {
  const str = (key: string) => {
    const v = params[key];
    if (typeof v === "string") return v;
    if (Array.isArray(v) && v[0]) return String(v[0]);
    return "";
  };
  return {
    playerId: str("playerId"),
    playerName: str("playerName") || "Player",
    playerAge: str("playerAge"),
    playerLocation: str("playerLocation"),
    playerSkill: str("playerSkill"),
    playerPurpose: str("playerPurpose"),
    sportEmoji: str("sportEmoji") || "🎾",
    isOrganizerChat: str("isOrganizerChat") === "true",
    eventId: str("eventId"),
  };
}

function formatVoiceDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function MessageAvatar({
  name,
  photo,
  onPress,
}: {
  name: string;
  photo?: string | null;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={{ marginHorizontal: 2 }}>
      {photo ? (
        <Image
          source={{ uri: photo }}
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            borderWidth: 1,
            borderColor: "#e2e8f0",
          }}
        />
      ) : (
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: "#15803d",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: "#ffffff", fontSize: 13, fontWeight: "800" }}>
            {name?.[0]?.toUpperCase() ?? "?"}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

function VenueMessageBubble({ msg }: { msg: ChatMessage }) {
  const bookingUrl = msg.venueUrl ?? "https://www.google.com";

  return (
    <View style={styles.venueBubbleInner}>
      <Text style={styles.venueBubbleName}>{msg.venueName}</Text>
      {msg.venueArea ? (
        <Text style={styles.venueBubbleArea}>{msg.venueArea}</Text>
      ) : null}
      <Text style={styles.venueBubbleMeta}>
        {msg.venueCourts} | {msg.venuePrice} | {msg.venueRating}
      </Text>
      {msg.venueAvailable ? (
        <Text style={styles.venueBubbleAvailable}>{msg.venueAvailable}</Text>
      ) : null}
      <Pressable onPress={() => void Linking.openURL(bookingUrl)}>
        <Text style={styles.venueBookLink}>Book Now →</Text>
      </Pressable>
    </View>
  );
}

function VoiceMessageBubble({
  msg,
  isSent,
}: {
  msg: ChatMessage;
  isSent: boolean;
}) {
  const player = useAudioPlayer(msg.voiceUri ? { uri: msg.voiceUri } : null)
  const [playing, setPlaying] = useState(false)
  const [positionMs, setPositionMs] = useState(0)
  const [durationMs, setDurationMs] = useState((msg.voiceDurationSec ?? 0) * 1000)

  const durationLabel = formatVoiceDuration(msg.voiceDurationSec ?? 0);
  const progress = durationMs > 0 ? Math.min(1, positionMs / durationMs) : 0

  const togglePlay = async () => {
    if (!msg.voiceUri) return
    try {
      await AudioModule.setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
      })
      if (playing) {
        player.pause()
        setPlaying(false)
      } else {
        player.play()
        setPlaying(true)
      }
    } catch {
      setPlaying(false)
    }
  };

  return (
    <View style={styles.voiceBubbleInner}>
      <Text
        style={[
          styles.voiceMessageLine,
          isSent && styles.voiceMessageLineSent,
        ]}
      >
        Voice message · {durationLabel}
      </Text>

      <Pressable
        onPress={() => void togglePlay()}
        style={[
          styles.voicePlayBtn,
          isSent ? styles.voicePlayBtnSent : styles.voicePlayBtnReceived,
        ]}
        disabled={!msg.voiceUri}
      >
        <Ionicons
          name={playing ? "pause" : "play"}
          size={16}
          color={isSent ? "#ffffff" : ACCENT_GREEN}
        />
      </Pressable>

      <View
        style={[
          styles.voiceProgressTrack,
          isSent && styles.voiceProgressTrackSent,
        ]}
      >
        <View
          style={[
            styles.voiceProgressFill,
            isSent && styles.voiceProgressFillSent,
            { width: `${progress * 100}%` },
          ]}
        />
      </View>
    </View>
  );
}

function getSheetActions(msg: ChatMessage): SheetAction[] {
  if (msg.recalled || msg.isConvertedTranscript) return [];

  if (msg.sent) {
    if (msg.type === "voice") {
      return [
        { key: "recall", label: "Recall", tone: "destructive" },
        { key: "delete", label: "Delete", tone: "destructive" },
        { key: "convert", label: "Convert to Text", tone: "primary" },
      ];
    }
    return [
      { key: "recall", label: "Recall", tone: "destructive" },
      { key: "delete", label: "Delete", tone: "destructive" },
    ];
  }

  if (msg.type === "voice") {
    return [
      { key: "delete", label: "Delete", tone: "destructive" },
      { key: "convert", label: "Convert to Text", tone: "primary" },
    ];
  }

  return [{ key: "delete", label: "Delete", tone: "destructive" }];
}

function getSentMessagePreview(
  msg: Omit<ChatMessage, "id" | "createdAt">
): string | null {
  if (!msg.sent) return null;
  if (msg.type === "text") return msg.text?.trim() || "Message";
  if (msg.type === "photo" || msg.type === "image") return "Photo";
  if (msg.type === "voice") return "Voice message";
  if (msg.type === "venue") return `📍 ${msg.venueName ?? "Venue"}`;
  if (msg.type === "location") return msg.locationLabel ?? "Location";
  if (msg.type === "sharedEvent") return `📅 ${msg.sharedEventTitle ?? "Event"}`;
  return "Message";
}

function permissionAlert(kind: "camera" | "photos" | "microphone") {
  const labels = {
    camera: "camera",
    photos: "photo library",
    microphone: "microphone",
  };
  Alert.alert(
    "Permission needed",
    `Enable ${labels[kind]} access in Settings to use this feature.`,
    [{ text: "OK" }]
  );
}

export default function ChatConversationScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY)
  const recordTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordStartRef = useRef(0);
  const isRecordingRef = useRef(false);
  const isFinishingRef = useRef(false);
  const voiceInputModeRef = useRef(false);
  const startRecordingRef = useRef<() => Promise<void>>(async () => {});
  const cancelRecordingRef = useRef<() => Promise<void>>(async () => {});
  const stopAndSendRecordingRef = useRef<() => Promise<void>>(async () => {});
  const showCancelZoneRef = useRef<() => void>(() => {});
  const hideCancelZoneRef = useRef<(onHidden?: () => void) => void>(() => {});
  const cancelZoneSlide = useRef(new Animated.Value(0)).current;

  const rawParams = useLocalSearchParams<{
    playerId?: string;
    playerName?: string;
    playerAge?: string;
    playerLocation?: string;
    playerSkill?: string;
    playerPurpose?: string;
    sportEmoji?: string;
    isOrganizerChat?: string;
    eventId?: string;
    shareEvent?: string;
    fromGroupChat?: string;
    isProPlayer?: string;
    playerTitle?: string;
  }>();
  const isProPlayer = rawParams.isProPlayer ?? "";
  const playerTitle = rawParams.playerTitle ?? "";
  const shareEventParam = typeof rawParams.shareEvent === "string" ? rawParams.shareEvent : undefined;

  const playerParams = useMemo(
    () => buildPlayerParams(rawParams),
    [rawParams]
  );

  const {
    playerName,
    playerLocation,
    playerSkill,
    sportEmoji,
    isOrganizerChat,
    eventId,
  } = playerParams;

  const playerId =
    playerParams.playerId || `convo-${playerParams.playerName}`;
  const purePlayerId = String(playerId)

  const resolveOtherUserId = (convId: string, myId: string): string => {
    const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
    const matches = convId.match(uuidRegex)
    if (matches && matches.length === 2) {
      return matches[0] === myId ? matches[1] : matches[0]
    }
    if (matches && matches.length === 1) {
      return matches[0]
    }
    return convId
  }

  const isOrganizerChatParam =
    typeof rawParams.isOrganizerChat === "string"
      ? rawParams.isOrganizerChat
      : isOrganizerChat
        ? "true"
        : "";
  const isMatchChat = isOrganizerChatParam !== "true";

  const getConversationId = (userId: string, otherId: string) => {
    return [userId, otherId].sort().join('_')
  }

  const matchSport = useMemo(
    () => MATCH_SPORTS.find((s) => s.emoji === sportEmoji),
    [sportEmoji]
  );

  const sportId = matchSport?.id ?? "tennis";

  const MESSAGES_KEY = `messages_${playerName}`;
  const LIMIT_KEY = `matchLimit_${playerName}`;

  const [inputText, setInputText] = useState("");
  const [messageLimit, setMessageLimit] = useState<{
    firstMessageSentAt: number | null;
    followUpSentAt: number | null;
    unlocked: boolean;
  }>({ firstMessageSentAt: null, followUpSentAt: null, unlocked: false });
  const messageLimitRef = useRef(messageLimit);
  messageLimitRef.current = messageLimit;
  const [showAISuggestions, setShowAISuggestions] = useState(false);
  const [aiSuggestions, setAiSuggestions] = useState<string[]>([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [messagesLoaded, setMessagesLoaded] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const [fullImageUri, setFullImageUri] = useState<string | null>(null);
  const [voiceInputMode, setVoiceInputMode] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [cancelZoneVisible, setCancelZoneVisible] = useState(false);
  const [cancelZoneHighlighted, setCancelZoneHighlighted] = useState(false);
  const [toast, setToast] = useState("");
  const [isConverting, setIsConverting] = useState(false);
  const [chatLeft, setChatLeft] = useState(false)
  const [chatLeftBy, setChatLeftBy] = useState('')
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [actionSheetMessageId, setActionSheetMessageId] = useState<
    string | null
  >(null);
  const [venueModalVisible, setVenueModalVisible] = useState(false);
  const [myProfile, setMyProfile] = useState<{
    name?: string;
    photo?: string | null;
  } | null>(null);

  useEffect(() => {
    void getCurrentUser().then(() => {
      void AsyncStorage.getItem("userProfile").then((raw) => {
        if (raw) {
          try {
            setMyProfile(JSON.parse(raw) as { name?: string; photo?: string | null });
          } catch {
            /* ignore */
          }
        }
      });
    });
  }, []);

  const headerTitle = `${sportEmoji} ${playerName}`;
  const subtitle = [playerSkill, playerLocation].filter(Boolean).join(" · ");
  const showSendButton =
    !voiceInputMode && !isRecording && inputText.trim().length > 0;

  voiceInputModeRef.current = voiceInputMode;

  const scrollToEnd = useCallback(() => {
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: false }), 80);
  }, []);

  const showToast = useCallback((message: string, durationMs = 2500) => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
    }
    setToast(message);
    toastTimeoutRef.current = setTimeout(() => {
      setToast("");
      toastTimeoutRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    const updateOtherUserProfile = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return

        const otherUserId = resolveOtherUserId(purePlayerId, user.id)
        if (!otherUserId || otherUserId === purePlayerId) return

        const { data: profile } = await supabase
          .from('profiles')
          .select('skill_level, name, location, purpose')
          .eq('id', otherUserId)
          .single()
        
        const { data: sportRow } = await supabase
          .from('profile_sports')
          .select('skill_level')
          .eq('user_id', otherUserId)
          .eq('sport', sportId)
          .maybeSingle()

        if (profile) {
          // Update conversation with latest profile info
          await supabase.from('conversations').update({
            player_skill: sportRow?.skill_level ?? profile.skill_level ?? '',
            player_name: profile.name ?? '',
            player_location: profile.location ?? '',
            player_purpose: profile.purpose ?? '',
            updated_at: new Date().toISOString(),
          })
          .eq('id', getConversationId(user.id, otherUserId))
          .eq('user_id', user.id)
        }
      } catch {
        // fail silently
      }
    }

    void updateOtherUserProfile()
  }, [purePlayerId])

  useEffect(() => {
    const checkLeftChat = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return

        const otherUserId = resolveOtherUserId(purePlayerId, user.id)
        const convId = getConversationId(user.id, otherUserId)

        // Check if there's a system unfriend message
        const { data: systemMsg } = await supabase
          .from('messages')
          .select('text, user_id, created_at')
          .eq('conversation_id', convId)
          .eq('type', 'system')
          .ilike('text', '%has left this chat%')
          .neq('user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(1)

        if (!systemMsg || systemMsg.length === 0) return

        // Check if there are any messages AFTER the system message
        const { data: newMsgs } = await supabase
          .from('messages')
          .select('id')
          .eq('conversation_id', convId)
          .neq('type', 'system')
          .gt('created_at', systemMsg[0].created_at)
          .limit(1)

        // Only show banner if no new messages after unfriend
        if (!newMsgs || newMsgs.length === 0) {
          setChatLeft(true)
          setChatLeftBy(systemMsg[0].text ?? 'User has left this chat')
        }
      } catch {
        // fail silently
      }
    }
    void checkLeftChat()
  }, [purePlayerId])

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }
    };
  }, []);

  const saveConversation = useCallback(async () => {
    console.log('saveConversation called')
    try {
      const raw = await AsyncStorage.getItem(CONVERSATIONS_STORAGE_KEY);
      const convos = raw ? (JSON.parse(raw) as Record<string, unknown>[]) : [];

      const msgs = messagesRef.current;
      const convoData = {
        id: playerId,
        playerName,
        sportEmoji: sportEmoji || "🎾",
        playerSkill: playerSkill || "",
        playerLocation: playerLocation || "",
        playerPurpose: playerParams.playerPurpose || "",
        playerAge: playerParams.playerAge || "",
        lastMessage: msgs[msgs.length - 1]?.text || "",
        lastMessageTime: Date.now(),
        unread: false,
        isOrganizerChat: isOrganizerChatParam === "true",
        eventId: eventId || null,
        isProPlayer: isProPlayer === "true",
        playerTitle: playerTitle || "",
      };

      const existing = convos.findIndex(
        (c: { playerName?: string }) => c.playerName === playerName
      );

      if (existing >= 0) {
        convos[existing] = { ...convos[existing], ...convoData };
      } else {
        convos.unshift(convoData);
      }

      await AsyncStorage.setItem(
        CONVERSATIONS_STORAGE_KEY,
        JSON.stringify(convos)
      );
    } catch (e) {
      // ignore
    }

    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (user) {
        const otherUserId = resolveOtherUserId(purePlayerId, user.id)
        const lastMsg = messagesRef.current[messagesRef.current.length - 1]
        await supabase.from('conversations').upsert({
          id: getConversationId(user.id, otherUserId),
          user_id: user.id,
          player_name: playerName,
          player_location: playerLocation,
          player_skill: playerSkill,
          player_purpose: playerParams.playerPurpose,
          player_age: playerParams.playerAge,
          sport_emoji: sportEmoji,
          last_message: lastMsg?.text ?? '',
          last_message_time: Date.now(),
          unread: false,
          is_organizer_chat: isOrganizerChatParam === 'true',
          is_pro_player: isProPlayer === 'true',
          player_title: playerTitle ?? '',
          updated_at: new Date().toISOString(),
        }, { onConflict: 'id,user_id' })


        // Get current user's profile for the other user's conversation
        const { data: myProfile } = await supabase
          .from('profiles')
          .select('name, location, skill_level, purpose')
          .eq('id', user.id)
          .single()
        
        const { data: mySportRow } = await supabase
          .from('profile_sports')
          .select('skill_level')
          .eq('user_id', user.id)
          .eq('sport', sportId)
          .maybeSingle()

        // Also create conversation for the other user
        try {
          await supabase.from('conversations').upsert({
            id: getConversationId(user.id, otherUserId),
            user_id: otherUserId,
            player_name: myProfile?.name ?? '',
            player_location: myProfile?.location ?? '',
            player_skill: mySportRow?.skill_level ?? myProfile?.skill_level ?? '',
            player_purpose: myProfile?.purpose ?? '',
            player_age: '',
            sport_emoji: sportEmoji,
            last_message: lastMsg?.text ?? '',
            last_message_time: Date.now(),
            unread: true,
            is_organizer_chat: false,
            is_pro_player: false,
            player_title: '',
            updated_at: new Date().toISOString(),
          }, { onConflict: 'id,user_id' })
          console.log('other user conv created for:', otherUserId)

          // If this is a fresh start, remove any old unfriend messages
          try {
            const { data: existingMsgs } = await supabase
              .from('messages')
              .select('id')
              .eq('conversation_id', getConversationId(user.id, otherUserId))
              .neq('type', 'system')
              .limit(1)

            // Only delete system messages if this appears to be a fresh conversation
            if (!existingMsgs || existingMsgs.length <= 1) {
              await supabase.from('messages').delete()
                .eq('conversation_id', getConversationId(user.id, otherUserId))
                .eq('type', 'system')
                .ilike('text', '%has left this chat%')
            }
          } catch {
            // fail silently
          }
        } catch (e) {
          console.log('other user conv error:', e)
        }
      }
    } catch {
      // fail silently
    }
  }, [
    eventId,
    isOrganizerChatParam,
    playerId,
    playerLocation,
    playerName,
    playerParams.playerAge,
    playerParams.playerPurpose,
    playerSkill,
    sportEmoji,
  ]);

  const updateLastMessage = useCallback(
    async (text: string) => {
      try {
        const raw = await AsyncStorage.getItem(CONVERSATIONS_STORAGE_KEY);
        const convos = raw ? (JSON.parse(raw) as Record<string, unknown>[]) : [];
        const updated = convos.map((c: { playerName?: string }) =>
          c.playerName === playerName
            ? { ...c, lastMessage: text, lastMessageTime: Date.now() }
            : c
        );
        await AsyncStorage.setItem(
          CONVERSATIONS_STORAGE_KEY,
          JSON.stringify(updated)
        );
      } catch {
        // ignore
      }
    },
    [playerName]
  );

  const persistAfterSend = useCallback(
    async (previewText: string) => {
      await saveConversation();
      if (previewText) {
        await updateLastMessage(previewText);
      }
    },
    [saveConversation, updateLastMessage]
  );

  const handleReceivedMessage = useCallback(async () => {
    if (isMatchChat && !messageLimit.unlocked) {
      const updated = {
        ...messageLimit,
        unlocked: true,
        firstMessageSentAt: null,
        followUpSentAt: null,
      };
      setMessageLimit(updated);
      await AsyncStorage.setItem(LIMIT_KEY, JSON.stringify(updated));

      const expiredRaw = await AsyncStorage.getItem("expiredMatches");
      const expired = expiredRaw ? JSON.parse(expiredRaw) : {};
      delete expired[playerId];
      await AsyncStorage.setItem("expiredMatches", JSON.stringify(expired));

      const messagedRaw = await AsyncStorage.getItem("messagedPlayers");
      const messaged = messagedRaw ? JSON.parse(messagedRaw) : {};
      messaged[playerId] = Date.now();
      await AsyncStorage.setItem("messagedPlayers", JSON.stringify(messaged));

      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (user) {
          await supabase.from('match_limits').upsert({
            sender_id: user.id,
            receiver_id: String(playerId),
            first_message_at: null,
            follow_up_sent_at: null,
            is_unlocked: true,
            updated_at: new Date().toISOString(),
          })
        }
      } catch {
        // fail silently
      }
    }
  }, [isMatchChat, messageLimit, playerId, LIMIT_KEY]);

  const appendMessage = useCallback(
    (msg: Omit<ChatMessage, "id" | "createdAt">) => {
      if (!msg.sent && !isViewingRef.current) {
        void incrementUnreadPrivate();
      }
      if (!msg.sent && isMatchChat) {
        void handleReceivedMessage();
      }
      setMessages((prev) => {
        const next = [
          ...prev,
          {
            ...msg,
            id: `msg-${Date.now()}-${Math.random()}`,
            createdAt: Date.now(),
          },
        ];
        messagesRef.current = next;
        return next;
      });
      scrollToEnd();
      if (msg.sent) {
        const preview = getSentMessagePreview(msg);
        void persistAfterSend(preview ?? "");
        void saveLimitAfterSend();
        void (async () => {
          try {
            const { data: { user } } = await supabase.auth.getUser()
            if (user) {
              const otherUserId = resolveOtherUserId(purePlayerId, user.id)
              const newMsg = messagesRef.current[messagesRef.current.length - 1]
              if (newMsg && newMsg.sent) {
                await supabase.from('messages').upsert({
                  id: newMsg.id,
                  conversation_id: getConversationId(user.id, otherUserId),
                  user_id: user.id,
                  sent: newMsg.sent,
                  type: newMsg.type ?? 'text',
                  text: newMsg.text ?? null,
                  created_at: newMsg.createdAt,
                  recalled: newMsg.recalled ?? false,
                  voice_uri: newMsg.voiceUri ?? null,
                  voice_duration_sec: newMsg.voiceDurationSec ?? null,
                  photo_uri: newMsg.imageUri ?? null,
                  venue_name: newMsg.venueName ?? null,
                  venue_area: newMsg.venueArea ?? null,
                })
              }
            }
          } catch {
            // fail silently
          }
        })()
      }
    },
    // saveLimitAfterSend reads from ref so no dep needed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [persistAfterSend, scrollToEnd, isMatchChat, handleReceivedMessage]
  );

  const appendMessageRef = useRef(appendMessage)
  useEffect(() => {
    appendMessageRef.current = appendMessage
  }, [appendMessage])

  const isViewingRef = useRef(true)
  useEffect(() => {
    isViewingRef.current = true
    return () => {
      isViewingRef.current = false
    }
  }, [])

  // Realtime subscription for incoming messages
  useEffect(() => {
    let channel: ReturnType<typeof supabase.channel> | null = null

    const setupRealtime = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return

      const otherUserId = resolveOtherUserId(purePlayerId, user.id)
      const conversationId = getConversationId(user.id, otherUserId)
      channel = supabase
        .channel(`messages:${conversationId}`)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            const newMsg = payload.new as any

            if (newMsg.user_id !== user.id) {
              if (
                newMsg.type === 'system' &&
                typeof newMsg.text === 'string' &&
                newMsg.text.includes('has left this chat')
              ) {
                // other person unfriended -> show banner immediately
                setChatLeft(true)
                setChatLeftBy(newMsg.text)
              } else if (newMsg.type !== 'system') {
                // other person sent a normal message again (rematch)
                // -> hide banner immediately
                setChatLeft(false)
                setChatLeftBy('')
              }
            }

            if (newMsg.user_id !== user.id) {
              appendMessageRef.current({
                type: newMsg.type ?? 'text',
                text: newMsg.text ?? '',
                sent: false,
                createdAt: newMsg.created_at,
                recalled: newMsg.recalled ?? false,
                voiceUri: newMsg.voice_uri ?? undefined,
                voiceDurationSec: newMsg.voice_duration_sec ?? undefined,
                imageUri: newMsg.photo_uri ?? undefined,
                venueName: newMsg.venue_name ?? undefined,
                venueArea: newMsg.venue_area ?? undefined,
              })

              // Update conversation unread in AsyncStorage
              void (async () => {
                try {
                  const raw = await AsyncStorage.getItem('conversations')
                  const convos = raw ? JSON.parse(raw) : []
                  const updated = convos.map((c: any) =>
                    (c.id === conversationId || c.playerName === playerName)
                      ? { ...c, unread: true, lastMessage: newMsg.text, lastMessageTime: newMsg.created_at }
                      : c
                  )
                  await AsyncStorage.setItem('conversations', JSON.stringify(updated))
                } catch {
                  // fail silently
                }
              })()
            }
          }
        )
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'messages',
            filter: `conversation_id=eq.${conversationId}`,
          },
          (payload) => {
            const updatedMsg = payload.new as any
            if (updatedMsg.recalled) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === updatedMsg.id ? { ...m, recalled: true } : m
                )
              )
            }
          }
        )
        .subscribe()
    }

    void setupRealtime()

    return () => {
      if (channel) {
        void supabase.removeChannel(channel)
      }
    }
  }, [playerId])

  // Load match-limit state on mount
  useEffect(() => {
    const loadLimit = async () => {
      // First try AsyncStorage
      const raw = await AsyncStorage.getItem(LIMIT_KEY)

      if (raw) {
        const saved = JSON.parse(raw)
        const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000
        const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000
        const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000

        if (saved.firstMessageSentAt && !saved.unlocked) {
          const fiveDaysLater = saved.firstMessageSentAt + FIVE_DAYS_MS
          const followUpWindowEnd = fiveDaysLater + TWO_DAYS_MS

          let expiredAt: number | null = null
          if (!saved.followUpSentAt && Date.now() >= followUpWindowEnd) {
            expiredAt = followUpWindowEnd
          }
          if (saved.followUpSentAt) {
            const twoDaysLater = saved.followUpSentAt + TWO_DAYS_MS
            if (Date.now() >= twoDaysLater) {
              expiredAt = twoDaysLater
            }
          }

          if (expiredAt && Date.now() - expiredAt >= THREE_DAYS_MS) {
            const reset = {
              firstMessageSentAt: null,
              followUpSentAt: null,
              unlocked: false
            }
            setMessageLimit(reset)
            await AsyncStorage.setItem(LIMIT_KEY, JSON.stringify(reset))
            const expiredRaw = await AsyncStorage.getItem('expiredMatches')
            const expired = expiredRaw ? JSON.parse(expiredRaw) : {}
            delete expired[playerId]
            await AsyncStorage.setItem('expiredMatches', JSON.stringify(expired))
            const messagedRaw = await AsyncStorage.getItem('messagedPlayers')
            const messaged = messagedRaw ? JSON.parse(messagedRaw) : {}
            delete messaged[playerId]
            await AsyncStorage.setItem('messagedPlayers', JSON.stringify(messaged))

            // Also clear in Supabase
            try {
              const { data: { user } } = await supabase.auth.getUser()
              if (user) {
                await supabase.from('match_limits')
                  .delete()
                  .eq('sender_id', user.id)
                  .eq('receiver_id', String(playerId))
                await supabase.from('expired_matches')
                  .delete()
                  .eq('user_id', user.id)
                  .eq('expired_user_id', String(playerId))
                await supabase.from('messaged_players')
                  .delete()
                  .eq('user_id', user.id)
                  .eq('messaged_user_id', String(playerId))
              }
            } catch {
              // fail silently
            }
            return
          }
        }
        setMessageLimit(saved)
        return
      }

      // If no AsyncStorage, try Supabase (e.g. new device)
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return

        const { data } = await supabase
          .from('match_limits')
          .select('*')
          .eq('sender_id', user.id)
          .eq('receiver_id', String(playerId))
          .single()

        if (data) {
          const fromSupabase = {
            firstMessageSentAt: data.first_message_at,
            followUpSentAt: data.follow_up_sent_at,
            unlocked: data.is_unlocked,
          }
          setMessageLimit(fromSupabase)
          await AsyncStorage.setItem(LIMIT_KEY, JSON.stringify(fromSupabase))
        }
      } catch {
        // fail silently
      }
    }
    void loadLimit()
    // LIMIT_KEY and playerId are stable for the lifetime of this screen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load persisted messages on mount, then mark ready
  useEffect(() => {
    const loadMessages = async () => {
      const raw = await AsyncStorage.getItem(MESSAGES_KEY)
      let localMessages: ChatMessage[] = []

      if (raw) {
        try {
          const saved = JSON.parse(raw) as ChatMessage[]
          if (Array.isArray(saved) && saved.length > 0) {
            localMessages = saved
            setMessages(saved)
            setMessagesLoaded(true)
          }
        } catch {
          /* ignore malformed data */
        }
      }

      // Always fetch from Supabase to get latest recalled status
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (user) {
          const otherUserId = resolveOtherUserId(purePlayerId, user.id)
          const { data: supabaseMessages } = await supabase
            .from('messages')
            .select('*')
            .eq('conversation_id', getConversationId(user.id, otherUserId))
            .order('created_at', { ascending: true })


          if (supabaseMessages && supabaseMessages.length > 0) {
            const mapped: ChatMessage[] = supabaseMessages.map((m: any) => ({
              id: m.id,
              type: m.type ?? 'text',
              text: m.text ?? '',
              sent: m.user_id === user.id,
              createdAt: m.created_at,
              recalled: m.recalled ?? false,
              voiceUri: m.voice_uri ?? undefined,
              voiceDurationSec: m.voice_duration_sec ?? undefined,
              imageUri: m.photo_uri ?? undefined,
              venueName: m.venue_name ?? undefined,
              venueArea: m.venue_area ?? undefined,
            }))
            setMessages(mapped)
            await AsyncStorage.setItem(MESSAGES_KEY, JSON.stringify(mapped))
          }
        }
      } catch {
        // fail silently - use local data
      }

      setMessagesLoaded(true)
    }
    void loadMessages()
    // MESSAGES_KEY and playerId are stable for the lifetime of this screen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist every time messages change (after initial load)
  useEffect(() => {
    if (!messagesLoaded) return;
    if (messages.length > 0) {
      void AsyncStorage.setItem(MESSAGES_KEY, JSON.stringify(messages));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, messagesLoaded]);

  // Send the shared event card once messages are loaded from storage
  useEffect(() => {
    if (!messagesLoaded) return;
    if (!shareEventParam) return;
    try {
      const ev = JSON.parse(shareEventParam) as {
        id?: number;
        title?: string;
        sport?: string;
        location?: string;
        time?: string;
        spots?: number;
        maxSpots?: number;
      };
      appendMessage({
        type: "sharedEvent",
        sent: true,
        sharedEventId: ev.id,
        sharedEventTitle: ev.title,
        sharedEventSport: ev.sport,
        sharedEventLocation: ev.location,
        sharedEventTime: ev.time,
        sharedEventSpots: ev.spots,
        sharedEventMaxSpots: ev.maxSpots,
        sharedEventData: shareEventParam,
      });
      void updateLastMessage(`📅 ${ev.title ?? "Event"}`);
    } catch {
      /* invalid JSON — ignore */
    }
    // Run once after messages are loaded; both deps are stable after mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messagesLoaded]);

  const shouldShowTime = (msgs: ChatMessage[], index: number): boolean => {
    if (index === 0) return true;
    const current = msgs[index];
    const previous = msgs[index - 1];
    if (!current.createdAt || !previous.createdAt) return true;
    return current.createdAt - previous.createdAt > 60 * 1000;
  };

  const formatMessageTimestamp = (createdAt: number): string => {
    if (!createdAt) return "";
    const now = new Date();
    const msgDate = new Date(createdAt);
    const nowDay = new Date(
      now.getFullYear(), now.getMonth(), now.getDate()
    ).getTime();
    const msgDay = new Date(
      msgDate.getFullYear(), msgDate.getMonth(), msgDate.getDate()
    ).getTime();
    const diffDays = Math.round((nowDay - msgDay) / (1000 * 60 * 60 * 24));
    const timeStr = msgDate.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    if (diffDays === 0) return timeStr;
    if (diffDays === 1) return `Yesterday ${timeStr}`;
    if (diffDays < 7)
      return `${msgDate.toLocaleDateString("en-US", { weekday: "short" })} ${timeStr}`;
    return `${msgDate.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${timeStr}`;
  };

  const openProfile = () => {
    router.push({
      pathname: "/player-profile",
      params: {
        playerId: playerParams.playerId,
        playerName: playerParams.playerName,
        playerAge: playerParams.playerAge,
        playerLocation: playerParams.playerLocation,
        playerSkill: playerParams.playerSkill,
        playerPurpose: playerParams.playerPurpose,
        sportEmoji: playerParams.sportEmoji,
        hideLocation: "true",
        hideAvailability: "true",
      },
    });
  };

  const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
  const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;

  const canSendMessage = (() => {
    if (!isMatchChat) return true;
    if (!messagesLoaded) return false; // wait for messages to load
    if (messageLimit.unlocked) return true;
    if (!messageLimit.firstMessageSentAt) return true;

    const hasReceivedReply = messages.some((m) => !m.sent);
    if (hasReceivedReply) return true;

    const fiveDaysLater = messageLimit.firstMessageSentAt + FIVE_DAYS_MS;
    const followUpWindowEnd = fiveDaysLater + TWO_DAYS_MS;

    if (!messageLimit.followUpSentAt) {
      if (Date.now() >= fiveDaysLater && Date.now() < followUpWindowEnd) {
        return true;
      }
      return false;
    }

    const twoDaysLater = messageLimit.followUpSentAt + TWO_DAYS_MS;
    return Date.now() < twoDaysLater;
  })();

  const limitStatusMessage = (() => {
    if (!isMatchChat) return null;
    if (messageLimit.unlocked) return null;
    if (!messageLimit.firstMessageSentAt) return null;
    const hasReceivedReply = messages.some((m) => !m.sent);
    if (hasReceivedReply) return null;
    if (!messageLimit.followUpSentAt) {
      const fiveDaysLater = messageLimit.firstMessageSentAt + FIVE_DAYS_MS;
      const followUpWindowEnd = fiveDaysLater + TWO_DAYS_MS;

      if (Date.now() < fiveDaysLater) {
        const daysLeft = Math.ceil(
          (fiveDaysLater - Date.now()) / (24 * 60 * 60 * 1000)
        );
        return `Waiting for reply... Follow-up available in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`;
      }

      if (Date.now() >= fiveDaysLater && Date.now() < followUpWindowEnd) {
        const windowDaysLeft = Math.ceil(
          (followUpWindowEnd - Date.now()) / (24 * 60 * 60 * 1000)
        );
        return `No reply yet. Send a follow-up within ${windowDaysLeft} day${windowDaysLeft === 1 ? "" : "s"} or this match will expire.`;
      }

      if (Date.now() >= followUpWindowEnd) {
        return "This match has expired.";
      }
    }

    if (messageLimit.followUpSentAt) {
      const twoDaysLater = messageLimit.followUpSentAt + TWO_DAYS_MS;
      const daysLeft = Math.ceil(
        (twoDaysLater - Date.now()) / (24 * 60 * 60 * 1000)
      );
      if (Date.now() < twoDaysLater) {
        return `Follow-up sent. Waiting for reply... (${daysLeft} day${daysLeft === 1 ? "" : "s"} left)`;
      }
      return "This match has expired.";
    }

    return null;
  })();

  const saveExpired = async () => {
    const raw = await AsyncStorage.getItem("expiredMatches");
    const expired = raw ? JSON.parse(raw) : {};
    expired[playerId] = Date.now();
    await AsyncStorage.setItem("expiredMatches", JSON.stringify(expired));
  };

  const expiredSavedRef = useRef(false);

  useEffect(() => {
    if (
      limitStatusMessage === "This match has expired." &&
      !expiredSavedRef.current
    ) {
      expiredSavedRef.current = true;
      void saveExpired();
    }
  }, [limitStatusMessage]);

  const saveLimitAfterSend = async () => {
    if (!isMatchChat) return
    const current = messageLimitRef.current

    let updated = current

    if (!current.firstMessageSentAt) {
      updated = { ...current, firstMessageSentAt: Date.now() }
      setMessageLimit(updated)
      await AsyncStorage.setItem(LIMIT_KEY, JSON.stringify(updated))
    } else if (!current.followUpSentAt) {
      updated = { ...current, followUpSentAt: Date.now() }
      setMessageLimit(updated)
      await AsyncStorage.setItem(LIMIT_KEY, JSON.stringify(updated))
    }

    // Sync to Supabase
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (user) {
        await supabase.from('match_limits').upsert({
          sender_id: user.id,
          receiver_id: String(playerId),
          first_message_at: updated.firstMessageSentAt,
          follow_up_sent_at: updated.followUpSentAt,
          is_unlocked: updated.unlocked,
          updated_at: new Date().toISOString(),
        })
      }
    } catch {
      // fail silently - AsyncStorage already saved
    }
  };

  const generateSuggestions = async () => {
    setAiLoading(true);
    setAiSuggestions([]);
    try {
      const isFirstChat = messages.length === 0;

      const lastFewMessages = messages.slice(-6).map((m) => ({
        role: m.sent ? "assistant" : "user",
        content: m.text || "[media message]",
      }));

      const systemPrompt = isFirstChat
        ? `You are helping someone send an icebreaker message to a new sports match. ` +
          `The other person plays ${sportEmoji} at ${playerSkill} level from ${playerLocation}. ` +
          `Generate 3 short friendly icebreaker messages to start the conversation. ` +
          `Keep each under 20 words. Be casual and sports-focused. ` +
          `Return ONLY a JSON array of 3 strings, nothing else. ` +
          `Example: ["Hey! Would love to hit this weekend!", "Nice to match!", "When are you usually free to play?"]`
        : `You are helping someone reply in a sports chat conversation. ` +
          `The other person plays ${sportEmoji} at ${playerSkill} level. ` +
          `Based on the conversation, generate 3 natural reply options. ` +
          `Keep each under 20 words. Be casual and friendly. ` +
          `Return ONLY a JSON array of 3 strings, nothing else.`;

      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": process.env.EXPO_PUBLIC_ANTHROPIC_API_KEY || "",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: "claude-haiku-4-5-20251001",
          max_tokens: 200,
          system: systemPrompt,
          messages: isFirstChat
            ? [{ role: "user", content: "Generate icebreaker messages" }]
            : [
                ...lastFewMessages,
                { role: "user", content: "Generate reply suggestions" },
              ],
        }),
      });

      const data = await response.json();
      const text = data.content?.[0]?.text || "[]";
      const clean = text.replace(/```json|```/g, "").trim();
      const suggestions = JSON.parse(clean) as string[];
      setAiSuggestions(suggestions);
    } catch {
      setAiSuggestions([
        "Sounds great! 🎾",
        "When are you free to play?",
        "Let's schedule a game!",
      ]);
    } finally {
      setAiLoading(false);
    }
  };

  const toggleAISuggestions = async () => {
    if (showAISuggestions) {
      setShowAISuggestions(false);
      return;
    }
    setShowAISuggestions(true);
    await generateSuggestions();
  };

  const sendTextMessage = useCallback(() => {
    const text = inputText.trim();
    if (!text) return;
    setMessages((prev) => {
      const next = [
        ...prev,
        {
          id: `msg-${Date.now()}-${Math.random()}`,
          type: "text" as const,
          text,
          sent: true,
          createdAt: Date.now(),
        },
      ];
      messagesRef.current = next;
      return next;
    });
    setInputText("");
    scrollToEnd();
    void persistAfterSend(text);
    void saveLimitAfterSend();
    void (async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (user) {
          const otherUserId = resolveOtherUserId(purePlayerId, user.id)
          await supabase.from('messages').upsert({
            id: messagesRef.current[messagesRef.current.length - 1]?.id,
            conversation_id: getConversationId(user.id, otherUserId),
            user_id: user.id,
            sent: true,
            type: 'text',
            text: text,
            created_at: Date.now(),
            recalled: false,
          })
        }
      } catch {
        // fail silently
      }
    })()
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [inputText, persistAfterSend, scrollToEnd]);

  const sendPhoto = useCallback(
    async (uri: string) => {
      // Show local image immediately for good UX
      appendMessage({ type: "photo", imageUri: uri, sent: true })

      // Upload to Supabase Storage in background
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) return

        const otherUserId = resolveOtherUserId(purePlayerId, user.id)
        const filename = `${user.id}_${Date.now()}.jpg`
        const conversationId = getConversationId(user.id, otherUserId)
        const path = `private/${conversationId}/${filename}`

        // Read file as base64
        const base64 = await FileSystem.readAsStringAsync(uri, {
          encoding: 'base64',
        })

        const byteArray = Uint8Array.from(
          atob(base64).split('').map(c => c.charCodeAt(0))
        )

        const { error } = await supabase.storage
          .from('chat-images')
          .upload(path, byteArray, {
            contentType: 'image/jpeg',
            upsert: false,
          })

        if (error) {
          console.log('Storage upload error:', error.message)
          return
        }

        const { data: { publicUrl } } = supabase.storage
          .from('chat-images')
          .getPublicUrl(path)

        // Update message with public URL
        setMessages(prev => {
          const updated = prev.map(m =>
            m.imageUri === uri
              ? { ...m, imageUri: publicUrl }
              : m
          )
          messagesRef.current = updated
          void AsyncStorage.setItem(MESSAGES_KEY, JSON.stringify(updated))
          return updated
        })

        // Also update in Supabase messages table
        try {
          const msgs = messagesRef.current
          const uploadedMsg = msgs.find(m => m.imageUri === uri)
          if (uploadedMsg) {
            await supabase.from('messages').update({
              photo_uri: publicUrl
            }).eq('id', uploadedMsg.id)
          }
        } catch {
          // fail silently
        }

      } catch {
        // fail silently
      }
    },
    [appendMessage, purePlayerId]
  );

  const shareVenueInChat = useCallback(
    (venue: VenueSharePayload) => {
      appendMessage({
        type: "venue",
        sent: true,
        venueName: venue.venueName,
        venueArea: venue.venueArea,
        venueCourts: venue.venueCourts,
        venuePrice: venue.venuePrice,
        venueRating: venue.venueRating,
        venueAvailable: venue.venueAvailable,
        venueUrl: venue.venueUrl,
      });
    },
    [appendMessage]
  );

  const openCamera = async () => {
    try {
      const existing = await ImagePicker.getCameraPermissionsAsync();
      const permission = existing.granted
        ? existing
        : await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        permissionAlert("camera");
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'] as any,
        allowsEditing: true,
        quality: 0.8,
      });
      if (!result.canceled) {
        sendPhoto(result.assets[0].uri);
      }
    } catch {
      Alert.alert("", "Could not open the camera.");
    }
  };

  const openLibrary = async () => {
    try {
      const existing = await ImagePicker.getMediaLibraryPermissionsAsync();
      const permission = existing.granted
        ? existing
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        permissionAlert("photos");
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'] as any,
        allowsMultipleSelection: true,
        selectionLimit: 10,
        quality: 0.8,
      });
      if (!result.canceled && result.assets.length > 0) {
        for (const asset of result.assets) {
          void sendPhoto(asset.uri);
        }
      }
    } catch {
      Alert.alert("", "Could not open your photo library.");
    }
  };

  const clearRecordTimer = () => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
  };

  const stopRecordingInstance = async () => {
    try {
      const uri = await recorder.stop()
      return uri
    } catch {
      return null;
    }
  };

  const resetRecordingUi = useCallback(() => {
    setIsRecording(false);
    setCancelZoneHighlighted(false);
    setVoiceInputMode(false);
  }, []);

  const showCancelZone = useCallback(() => {
    Animated.spring(cancelZoneSlide, {
      toValue: 1,
      useNativeDriver: true,
      tension: 72,
      friction: 11,
    }).start();
  }, [cancelZoneSlide]);

  const hideCancelZone = useCallback((onHidden?: () => void) => {
    Animated.spring(cancelZoneSlide, {
      toValue: 0,
      useNativeDriver: true,
      tension: 72,
      friction: 11,
    }).start(({ finished }) => {
      if (finished) {
        setCancelZoneVisible(false);
        onHidden?.();
      }
    });
  }, [cancelZoneSlide]);

  const startRecording = useCallback(async () => {
    if (!voiceInputModeRef.current) return;

    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        permissionAlert("microphone");
        hideCancelZoneRef.current(() => resetRecordingUi());
        return;
      }

      await AudioModule.setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });

      await recorder.prepareToRecordAsync()
      recorder.record()

      recordStartRef.current = Date.now();
      isRecordingRef.current = true;

      clearRecordTimer();
      recordTimerRef.current = setInterval(() => {
        const sec = Math.floor((Date.now() - recordStartRef.current) / 1000);
        if (sec >= MAX_VOICE_SEC) {
          void stopAndSendRecordingRef.current();
        }
      }, 1000);
    } catch {
      Alert.alert("", "Could not start recording.");
      isRecordingRef.current = false;
      hideCancelZoneRef.current(() => resetRecordingUi());
    }
  }, [resetRecordingUi, recorder]);

  const cancelRecording = useCallback(async () => {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;

    clearRecordTimer();
    isRecordingRef.current = false;
    await stopRecordingInstance();
    isFinishingRef.current = false;
    hideCancelZone(() => {
      resetRecordingUi();
      showToast("Cancelled", 1800);
    });
  }, [hideCancelZone, resetRecordingUi, showToast]);

  const stopAndSendRecording = useCallback(async () => {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;

    clearRecordTimer();
    isRecordingRef.current = false;

    const uri = await stopRecordingInstance();
    const elapsed = Math.max(
      0,
      Math.floor((Date.now() - recordStartRef.current) / 1000)
    );

    isFinishingRef.current = false;

    const sendVoice = () => {
      if (elapsed < 1 || !uri) return;

      // Show local voice message immediately
      appendMessage({
        type: "voice",
        voiceUri: uri,
        voiceDurationSec: Math.min(elapsed, MAX_VOICE_SEC),
        sent: true,
      });

      // Upload to Supabase Storage in background
        void (async () => {
        try {
          const { data: { user } } = await supabase.auth.getUser()
          if (!user) return

          const otherUserId = resolveOtherUserId(purePlayerId, user.id)
          const filename = `${user.id}_${Date.now()}.m4a`
          const conversationId = getConversationId(user.id, otherUserId)
          const path = `private/${conversationId}/${filename}`

          const base64 = await FileSystem.readAsStringAsync(uri, {
            encoding: 'base64',
          })

          const byteArray = Uint8Array.from(
            atob(base64).split('').map(c => c.charCodeAt(0))
          )

          const { error } = await supabase.storage
            .from('chat-voice')
            .upload(path, byteArray, {
              contentType: 'audio/m4a',
              upsert: false,
            })

          if (error) return

          const { data: { publicUrl } } = supabase.storage
            .from('chat-voice')
            .getPublicUrl(path)

          // Update message with public URL
          setMessages(prev => {
            const updated = prev.map(m =>
              m.voiceUri === uri
                ? { ...m, voiceUri: publicUrl }
                : m
            )
            messagesRef.current = updated
            void AsyncStorage.setItem(MESSAGES_KEY, JSON.stringify(updated))
            return updated
          })

          // Update in Supabase messages table
          const uploadedMsg = messagesRef.current.find(m => m.voiceUri === uri)
          if (uploadedMsg) {
            await supabase.from('messages').update({
              voice_uri: publicUrl
            }).eq('id', uploadedMsg.id)
          }

        } catch {
          // fail silently - local voice already shown
        }
      })()
    };

    hideCancelZone(() => {
      resetRecordingUi();
      sendVoice();
    });
  }, [appendMessage, hideCancelZone, resetRecordingUi]);

  startRecordingRef.current = startRecording;
  cancelRecordingRef.current = cancelRecording;
  stopAndSendRecordingRef.current = stopAndSendRecording;
  showCancelZoneRef.current = () => {
    setCancelZoneVisible(true);
    showCancelZone();
  };
  hideCancelZoneRef.current = hideCancelZone;

  const holdPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        if (!voiceInputModeRef.current) return;
        Vibration.vibrate([...HOLD_VIBRATE_PATTERN]);
        setCancelZoneHighlighted(false);
        setIsRecording(true);
        showCancelZoneRef.current();
        void startRecordingRef.current();
      },
      onPanResponderMove: (_, gesture) => {
        setCancelZoneHighlighted(gesture.dy < CANCEL_DRAG_DY);
      },
      onPanResponderRelease: (_, gesture) => {
        if (gesture.dy < CANCEL_DRAG_DY) {
          void cancelRecordingRef.current();
        } else {
          void stopAndSendRecordingRef.current();
        }
      },
      onPanResponderTerminate: (_, gesture) => {
        if (gesture.dy < CANCEL_DRAG_DY) {
          void cancelRecordingRef.current();
        } else {
          void stopAndSendRecordingRef.current();
        }
      },
    })
  ).current;

  const toggleVoiceInputMode = () => {
    if (isRecordingRef.current) return;
    setVoiceInputMode((on) => {
      if (on) return false;
      inputRef.current?.blur();
      return true;
    });
  };

  const cancelZoneTranslateY = cancelZoneSlide.interpolate({
    inputRange: [0, 1],
    outputRange: [120, 0],
  });

  const cancelZoneOpacity = cancelZoneSlide.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });

  useEffect(() => {
    return () => {
      clearRecordTimer();
      void stopRecordingInstance();
    };
  }, []);

  const closeActionSheet = () => setActionSheetMessageId(null);

  const handleLongPress = useCallback((message: ChatMessage) => {
    if (message.recalled || message.isConvertedTranscript) return;
    setActionSheetMessageId(message.id);
  }, []);

  const actionSheetTarget = useMemo(
    () => messages.find((m) => m.id === actionSheetMessageId) ?? null,
    [messages, actionSheetMessageId]
  );

  const sheetActions = useMemo(
    () => (actionSheetTarget ? getSheetActions(actionSheetTarget) : []),
    [actionSheetTarget]
  );

  const handleConvertVoice = useCallback(
    async (target: ChatMessage) => {
      closeActionSheet();
      setIsConverting(true);

      try {
        if (!target.voiceUri) {
          throw new Error("Missing voice URI");
        }

        const transcribed = await convertVoiceToText(target.voiceUri);

        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === target.id);
          if (idx === -1) return prev;

          const existing = prev[idx + 1];
          if (
            existing?.isConvertedTranscript &&
            existing.convertedFromMessageId === target.id
          ) {
            return prev.map((m, i) =>
              i === idx + 1 ? { ...m, text: transcribed } : m
            );
          }

          const transcript: ChatMessage = {
            id: `msg-${Date.now()}-transcript`,
            type: "text",
            text: transcribed,
            sent: target.sent,
            createdAt: Date.now(),
            isConvertedTranscript: true,
            convertedFromMessageId: target.id,
          };

          const next = [...prev];
          next.splice(idx + 1, 0, transcript);
          return next;
        });
        scrollToEnd();
      } catch {
        showToast("Could not convert, please try again");
      } finally {
        setIsConverting(false);
        closeActionSheet();
      }
    },
    [scrollToEnd, showToast]
  );

  const handleSheetAction = async (key: SheetAction["key"]) => {
    if (!actionSheetMessageId) return;
    const targetId = actionSheetMessageId;

    if (key === "recall") {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id === targetId) {
            return { ...m, recalled: true };
          }
          if (m.convertedFromMessageId === targetId) {
            return { ...m, recalled: true };
          }
          return m;
        })
      );

      // Sync recall to Supabase
      try {
        await supabase
          .from('messages')
          .update({ recalled: true })
          .eq('id', targetId)
      } catch {
        // fail silently
      }

      closeActionSheet();
    } else if (key === "delete") {
      closeActionSheet();
      Alert.alert(
        "Delete Message",
        "This will remove the message from your view only.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () => {
              setMessages((prev) => prev.filter((m) => m.id !== targetId));
            },
          },
        ]
      );
    } else if (key === "convert") {
      if (isConverting) return;
      const target = messages.find((m) => m.id === targetId);
      if (target) void handleConvertVoice(target);
    }
  };

  const renderBubbleContent = (msg: ChatMessage) => {
    if (msg.recalled) {
      return <Text style={styles.recalledText}>Message recalled</Text>;
    }

    const isSent = msg.sent;

    if (
      (msg.type === "photo" || msg.type === "image") &&
      msg.imageUri
    ) {
      return (
        <Image source={{ uri: msg.imageUri }} style={styles.photoThumb} />
      );
    }

    if (msg.type === "location" && msg.locationLabel) {
      return (
        <View style={styles.locationBubbleInner}>
          <Ionicons
            name="location"
            size={18}
            color={isSent ? "#ffffff" : ACCENT_GREEN}
          />
          <Text
            style={[
              styles.locationBubbleText,
              !isSent && styles.locationBubbleTextReceived,
            ]}
          >
            {msg.locationLabel}
          </Text>
        </View>
      );
    }

    if (msg.type === "voice") {
      return <VoiceMessageBubble msg={msg} isSent={isSent} />;
    }

    if (msg.type === "venue" && msg.venueName) {
      return <VenueMessageBubble msg={msg} />;
    }

    if (msg.type === "sharedEvent") {
      return (
        <Pressable
          onPress={() =>
            router.push({
              pathname: "/event-details",
              params: {
                eventId: String(msg.sharedEventId ?? ""),
                eventData: msg.sharedEventData ?? "",
                joined: "false",
              },
            })
          }
          style={{ gap: 6, minWidth: 200 }}
        >
          <Text
            style={{
              fontSize: 11,
              color: "#86efac",
              fontWeight: "600",
              textTransform: "uppercase",
              letterSpacing: 0.5,
            }}
          >
            📅 Event
          </Text>
          <Text
            style={{ fontSize: 16, fontWeight: "800", color: "#ffffff" }}
          >
            {msg.sharedEventTitle}
          </Text>
          <Text style={{ fontSize: 13, color: "#dcfce7" }}>
            🏷️ {msg.sharedEventSport}
          </Text>
          <Text style={{ fontSize: 13, color: "#dcfce7" }}>
            📍 {msg.sharedEventLocation}
          </Text>
          <Text style={{ fontSize: 13, color: "#dcfce7" }}>
            🕐 {msg.sharedEventTime}
          </Text>
          <Text style={{ fontSize: 13, color: "#dcfce7" }}>
            👥 {msg.sharedEventSpots}/{msg.sharedEventMaxSpots} spots
          </Text>
          <View
            style={{
              marginTop: 4,
              backgroundColor: "rgba(255,255,255,0.2)",
              borderRadius: 8,
              paddingVertical: 6,
              alignItems: "center",
            }}
          >
            <Text
              style={{ color: "#ffffff", fontSize: 13, fontWeight: "700" }}
            >
              Tap to view event →
            </Text>
          </View>
        </Pressable>
      );
    }

    if (msg.isConvertedTranscript) {
      return (
        <Text style={styles.convertedTranscriptText}> {msg.text}</Text>
      );
    }

    return (
      <Text
        style={[
          styles.bubbleText,
          isSent ? styles.bubbleTextSent : styles.bubbleTextReceived,
        ]}
      >
        {msg.text}
      </Text>
    );
  };

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <View style={styles.header}>
          <Pressable
            onPress={() => router.back()}
            style={styles.headerBack}
            hitSlop={12}
          >
            <Ionicons name="chevron-back" size={24} color={GOLD} />
            <Text style={styles.headerBackText}>Back</Text>
          </Pressable>

          <View style={styles.headerCenter}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {headerTitle}
            </Text>
            {subtitle ? (
              <Text style={styles.headerSubtitle} numberOfLines={2}>
                {subtitle}
              </Text>
            ) : null}
            {isProPlayer === "true" && playerTitle ? (
              <Text
                style={{
                  color: GOLD,
                  fontSize: 11,
                  fontWeight: "600",
                  opacity: 0.9,
                  marginTop: 1,
                }}
              >
                ⭐ {playerTitle}
              </Text>
            ) : null}
          </View>

          <Pressable onPress={openProfile} style={styles.avatar} hitSlop={8}>
            <Ionicons name="person" size={20} color={GOLD} />
          </Pressable>
        </View>

        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={0}
        >
          <ScrollView
            ref={scrollRef}
            style={styles.messagesScroll}
            contentContainerStyle={styles.messagesContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            onContentSizeChange={() => {
              if (!messagesLoaded) return
              scrollRef.current?.scrollToEnd({ animated: false })
            }}
          >
            {messages.map((msg, index) => {
              const isSent = msg.sent;
              const isLocation = msg.type === "location";
              const isPhoto = msg.type === "photo" || msg.type === "image";
              const isVoice = msg.type === "voice";
              const isVenue = msg.type === "venue";
              const isSharedEvent = msg.type === "sharedEvent";
              const isConverted = msg.isConvertedTranscript;
              const isRecalled = msg.recalled;
              const canLongPress = !isRecalled && !isConverted;

              return (
                <React.Fragment key={msg.id}>
                  {shouldShowTime(messages, index) && !isConverted ? (
                    <Text style={styles.msgTimeLabel}>
                      {formatMessageTimestamp(msg.createdAt)}
                    </Text>
                  ) : null}
                <View
                  style={[
                    styles.bubbleRow,
                    isSent ? styles.bubbleRowSent : styles.bubbleRowReceived,
                    isConverted && styles.bubbleRowTranscript,
                  ]}
                >
                  {!isSent && !isConverted ? (
                    <MessageAvatar
                      name={playerName}
                      photo={null}
                      onPress={openProfile}
                    />
                  ) : null}

                  <Pressable
                    onLongPress={
                      canLongPress
                        ? () => handleLongPress(msg)
                        : undefined
                    }
                    onPress={
                      isPhoto && msg.imageUri && !isRecalled
                        ? () => setFullImageUri(msg.imageUri ?? null)
                        : undefined
                    }
                    delayLongPress={400}
                    style={[
                      styles.bubble,
                      isRecalled && styles.bubbleRecalled,
                      isConverted && !isRecalled && styles.bubbleConverted,
                      isSent &&
                        !isLocation &&
                        !isPhoto &&
                        !isVoice &&
                        !isVenue &&
                        !isSharedEvent &&
                        !isConverted &&
                        !isRecalled &&
                        styles.bubbleSent,
                      !isSent &&
                        !isLocation &&
                        !isPhoto &&
                        !isVoice &&
                        !isVenue &&
                        !isSharedEvent &&
                        !isConverted &&
                        !isRecalled &&
                        styles.bubbleReceived,
                      isVenue && !isRecalled && styles.bubbleVenue,
                      isSharedEvent && !isRecalled && styles.bubbleSharedEvent,
                      isLocation && isSent && !isRecalled && styles.bubbleLocation,
                      isLocation &&
                        !isSent &&
                        !isRecalled &&
                        styles.bubbleLocationReceived,
                      isPhoto && isSent && !isRecalled && styles.bubblePhotoSent,
                      isPhoto &&
                        !isSent &&
                        !isRecalled &&
                        styles.bubblePhotoReceived,
                      isVoice &&
                        isSent &&
                        !isRecalled &&
                        styles.bubbleVoiceSent,
                      isVoice &&
                        !isSent &&
                        !isRecalled &&
                        styles.bubbleVoice,
                    ]}
                  >
                    {renderBubbleContent(msg)}
                  </Pressable>

                  {isSent && !isConverted ? (
                    <MessageAvatar
                      name={myProfile?.name ?? "Me"}
                      photo={myProfile?.photo ?? null}
                      onPress={() => router.push("/my-profile")}
                    />
                  ) : null}
                </View>
                </React.Fragment>
              );
            })}
          </ScrollView>

          {showAISuggestions ? (
            <View style={styles.aiPanel}>
              <View style={styles.aiPanelHeader}>
                <View style={styles.aiPanelHeaderLeft}>
                  <View style={styles.aiIconDot}>
                    <Text style={styles.aiIconDotText}>✦</Text>
                  </View>
                  <Text style={styles.aiPanelLabel}>
                    {messages.length === 0 ? "AI Icebreaker" : "AI Suggestions"}
                  </Text>
                </View>
                <Pressable onPress={() => setShowAISuggestions(false)}>
                  <Ionicons name="close" size={16} color="#94a3b8" />
                </Pressable>
              </View>

              {aiLoading ? (
                <Text style={styles.aiLoadingText}>
                  Generating suggestions...
                </Text>
              ) : (
                <View style={styles.aiSuggestionsList}>
                  {aiSuggestions.map((suggestion, index) => (
                    <Pressable
                      key={index}
                      onPress={() => {
                        setInputText(suggestion);
                        setShowAISuggestions(false);
                      }}
                      style={styles.aiSuggestionPill}
                    >
                      <Text style={styles.aiSuggestionText}>{suggestion}</Text>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          ) : null}

          {limitStatusMessage ? (
            <View
              style={[
                styles.limitBanner,
                limitStatusMessage.includes("expired") &&
                  styles.limitBannerExpired,
              ]}
            >
              <Text
                style={[
                  styles.limitBannerText,
                  limitStatusMessage.includes("expired") &&
                    styles.limitBannerTextExpired,
                ]}
              >
                {limitStatusMessage}
              </Text>
            </View>
          ) : null}

          {cancelZoneVisible ? (
            <Animated.View
              style={[
                styles.cancelZone,
                {
                  opacity: cancelZoneOpacity,
                  transform: [{ translateY: cancelZoneTranslateY }],
                  backgroundColor: cancelZoneHighlighted
                    ? "#b91c1c"
                    : "#dc2626",
                },
              ]}
              pointerEvents="none"
            >
              <Text style={styles.cancelZoneTitle}>✕ Cancel</Text>
              <Text style={styles.cancelZoneSubtitle}>
                Slide here to cancel
              </Text>
            </Animated.View>
          ) : null}

          {chatLeft && (
            <View style={{
              backgroundColor: '#fee2e2',
              padding: 12,
              alignItems: 'center',
              borderTopWidth: 1,
              borderTopColor: '#fecaca',
            }}>
              <Text style={{ color: '#dc2626', fontSize: 13, fontWeight: '600' }}>
                {chatLeftBy}
              </Text>
              <Text style={{ color: '#dc2626', fontSize: 12, marginTop: 4 }}>
                You can no longer send messages
              </Text>
            </View>
          )}

          <View
            style={[
              styles.inputBar,
              { paddingBottom: Math.max(insets.bottom, 8) },
            ]}
          >
            <Pressable
              onPress={toggleVoiceInputMode}
              style={[styles.iconBtn, !canSendMessage && styles.iconBtnDisabled]}
              hitSlop={6}
              disabled={isRecording || !canSendMessage}
            >
              <Ionicons
                name={voiceInputMode ? "mic" : "mic-outline"}
                size={26}
                color={ACCENT_GREEN}
              />
            </Pressable>

            {voiceInputMode ? (
              <View
                style={[styles.inputCenter, styles.holdToTalkPill]}
                {...holdPanResponder.panHandlers}
              >
                <Text style={styles.holdToTalkText}>
                  {isRecording ? "Release to Send" : "Hold to Talk"}
                </Text>
              </View>
            ) : (
              <>
                <TextInput
                  ref={inputRef}
                  style={[styles.input, !canSendMessage && { opacity: 0.4 }]}
                  placeholder={canSendMessage ? "Type a message..." : "Messaging unavailable"}
                  placeholderTextColor="#94a3b8"
                  value={inputText}
                  onChangeText={setInputText}
                  multiline={false}
                  returnKeyType="send"
                  blurOnSubmit={false}
                  onSubmitEditing={sendTextMessage}
                  editable={canSendMessage && !chatLeft}
                />

                {showSendButton ? (
                  <Pressable
                    onPress={sendTextMessage}
                    disabled={!canSendMessage || chatLeft}
                    style={({ pressed }) => [
                      styles.sendBtn,
                      pressed && styles.sendBtnPressed,
                      (!canSendMessage || chatLeft) && { opacity: 0.4 },
                    ]}
                  >
                    <Ionicons name="arrow-up" size={22} color="#ffffff" />
                  </Pressable>
                ) : (
                  <View style={styles.sendPlaceholder} />
                )}
              </>
            )}

            <Pressable
              onPress={toggleAISuggestions}
              style={[
                styles.aiToggleBtn,
                showAISuggestions && styles.aiToggleBtnActive,
              ]}
              hitSlop={6}
              disabled={isRecording}
            >
              <Text
                style={[
                  styles.aiToggleBtnText,
                  showAISuggestions && styles.aiToggleBtnTextActive,
                ]}
              >
                ✦
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setVenueModalVisible(true)}
              style={[styles.iconBtn, !canSendMessage && styles.iconBtnDisabled]}
              hitSlop={6}
              disabled={isRecording || !canSendMessage}
            >
              <Ionicons
                name="location-outline"
                size={26}
                color={ACCENT_GREEN}
              />
            </Pressable>

            <Pressable
              onPress={openCamera}
              style={[styles.iconBtn, !canSendMessage && styles.iconBtnDisabled]}
              hitSlop={6}
              disabled={!canSendMessage}
            >
              <Ionicons name="camera-outline" size={26} color={ACCENT_GREEN} />
            </Pressable>

            <Pressable
              onPress={openLibrary}
              style={[styles.iconBtn, !canSendMessage && styles.iconBtnDisabled]}
              hitSlop={6}
              disabled={!canSendMessage}
            >
              <Ionicons name="image-outline" size={26} color={ACCENT_GREEN} />
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>

      {toast ? (
        <View style={styles.toast} pointerEvents="none">
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      <ChatVenueFinderModal
        visible={venueModalVisible}
        sportEmoji={sportEmoji}
        sportId={sportId}
        playerName={playerName}
        onClose={() => setVenueModalVisible(false)}
        onShareVenue={shareVenueInChat}
      />

      <Modal
        visible={actionSheetMessageId != null}
        transparent
        animationType="slide"
        onRequestClose={closeActionSheet}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable
            style={styles.sheetBackdropPress}
            onPress={closeActionSheet}
          />
          <View
            style={[
              styles.sheet,
              { paddingBottom: Math.max(insets.bottom, 8) },
            ]}
          >
            {sheetActions.map((action, index) => (
              <Pressable
                key={action.key}
                style={[
                  styles.sheetOption,
                  index < sheetActions.length - 1 && styles.sheetOptionBorder,
                ]}
                onPress={() => void handleSheetAction(action.key)}
              >
                <Text
                  style={[
                    styles.sheetOptionText,
                    action.tone === "destructive" &&
                      styles.sheetOptionDestructive,
                    action.tone === "primary" && styles.sheetOptionPrimary,
                  ]}
                >
                  {action.label}
                </Text>
              </Pressable>
            ))}
            <Pressable style={styles.sheetCancel} onPress={closeActionSheet}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={fullImageUri != null}
        transparent
        animationType="fade"
        onRequestClose={() => setFullImageUri(null)}
      >
        <Pressable
          style={styles.fullImageBackdrop}
          onPress={() => setFullImageUri(null)}
        >
          {fullImageUri ? (
            <Image
              source={{ uri: fullImageUri }}
              style={styles.fullImage}
              resizeMode="contain"
            />
          ) : null}
          <Pressable
            style={styles.fullImageClose}
            onPress={() => setFullImageUri(null)}
          >
            <Ionicons name="close" size={28} color="#ffffff" />
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: DARK_GREEN,
  },
  flex: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingBottom: 12,
    paddingTop: 4,
    backgroundColor: DARK_GREEN,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(212,175,55,0.25)",
  },
  headerBack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minWidth: 72,
  },
  headerBackText: {
    color: GOLD,
    fontSize: 16,
    fontWeight: "600",
  },
  headerCenter: {
    flex: 1,
    paddingHorizontal: 8,
  },
  headerTitle: {
    color: "#ffffff",
    fontSize: 17,
    fontWeight: "800",
  },
  headerSubtitle: {
    marginTop: 2,
    color: "#bbf7d0",
    fontSize: 12,
    lineHeight: 16,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "#065f46",
    borderWidth: 2,
    borderColor: GOLD,
    alignItems: "center",
    justifyContent: "center",
  },
  messagesScroll: {
    flex: 1,
    backgroundColor: "#f1f5f9",
  },
  messagesContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 12,
  },
  msgTimeLabel: {
    fontSize: 11,
    color: "#94a3b8",
    textAlign: "center",
    marginVertical: 4,
  },
  bubbleRow: {
    flexDirection: "row",
    marginBottom: 8,
  },
  bubbleRowSent: {
    justifyContent: "flex-end",
  },
  bubbleRowReceived: {
    justifyContent: "flex-start",
  },
  bubble: {
    maxWidth: "82%",
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    overflow: "hidden",
  },
  bubbleRecalled: {
    backgroundColor: "#e2e8f0",
    borderWidth: 0,
    paddingVertical: 8,
  },
  bubbleSent: {
    backgroundColor: ACCENT_GREEN,
    borderBottomRightRadius: 4,
  },
  bubbleReceived: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderBottomLeftRadius: 4,
  },
  bubbleLocation: {
    backgroundColor: ACCENT_GREEN,
    borderBottomRightRadius: 4,
    paddingVertical: 12,
  },
  bubbleLocationReceived: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderBottomLeftRadius: 4,
    paddingVertical: 12,
  },
  bubblePhotoSent: {
    padding: 4,
    backgroundColor: ACCENT_GREEN,
    borderBottomRightRadius: 4,
  },
  bubblePhotoReceived: {
    padding: 4,
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderBottomLeftRadius: 4,
  },
  bubbleVoice: {
    backgroundColor: "#e2e8f0",
    borderBottomLeftRadius: 4,
    minWidth: 200,
    borderWidth: 0,
  },
  bubbleVoiceSent: {
    backgroundColor: ACCENT_GREEN,
    borderBottomRightRadius: 4,
    minWidth: 200,
    borderWidth: 0,
  },
  recalledText: {
    fontSize: 13,
    fontStyle: "italic",
    color: "#94a3b8",
  },
  bubbleText: {
    fontSize: 16,
    lineHeight: 21,
  },
  bubbleTextSent: {
    color: "#ffffff",
  },
  bubbleTextReceived: {
    color: "#0f172a",
  },
  bubbleRowTranscript: {
    marginTop: -4,
  },
  bubbleConverted: {
    backgroundColor: "#e2e8f0",
    borderWidth: 0,
    paddingVertical: 8,
    maxWidth: "88%",
  },
  convertedTranscriptText: {
    fontSize: 16,
    fontStyle: "italic",
    color: "#475569",
    lineHeight: 20,
  },
  photoThumb: {
    width: 120,
    height: 120,
    borderRadius: 12,
  },
  locationBubbleInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  locationBubbleText: {
    color: "#ffffff",
    fontSize: 16,
    fontWeight: "600",
    flexShrink: 1,
  },
  locationBubbleTextReceived: {
    color: "#0f172a",
  },
  bubbleVenue: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: ACCENT_GREEN,
    borderBottomRightRadius: 4,
    maxWidth: "88%",
    paddingVertical: 12,
  },
  bubbleSharedEvent: {
    backgroundColor: "#15803d",
    borderRadius: 16,
    padding: 14,
    maxWidth: "88%",
    borderBottomRightRadius: 4,
  },
  venueBubbleInner: {
    gap: 6,
    minWidth: 220,
  },
  venueBubbleName: {
    fontSize: 16,
    fontWeight: "800",
    color: "#0f172a",
  },
  venueBubbleArea: {
    fontSize: 13,
    fontWeight: "600",
    color: ACCENT_GREEN,
  },
  venueBubbleMeta: {
    fontSize: 14,
    color: "#0f172a",
    marginTop: 2,
  },
  venueBubbleAvailable: {
    fontSize: 13,
    color: "#64748b",
  },
  venueBookLink: {
    color: "#15803d",
    fontWeight: "700",
    fontSize: 15,
    textDecorationLine: "underline",
    marginTop: 4,
  },
  voiceBubbleInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  voiceMessageLine: {
    fontSize: 16,
    fontWeight: "600",
    color: "#0f172a",
    flexShrink: 1,
  },
  voiceMessageLineSent: {
    color: "#ffffff",
  },
  voicePlayBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  voicePlayBtnSent: {
    backgroundColor: "rgba(255,255,255,0.25)",
  },
  voicePlayBtnReceived: {
    backgroundColor: "#cbd5e1",
  },
  voiceProgressTrack: {
    flex: 1,
    minWidth: 60,
    height: 4,
    borderRadius: 2,
    backgroundColor: "#cbd5e1",
    overflow: "hidden",
  },
  voiceProgressTrackSent: {
    backgroundColor: "rgba(255,255,255,0.35)",
  },
  voiceProgressFill: {
    height: "100%",
    backgroundColor: ACCENT_GREEN,
    borderRadius: 2,
  },
  voiceProgressFillSent: {
    backgroundColor: "#ffffff",
  },
  cancelZone: {
    width: "100%",
    height: 120,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    backgroundColor: "#dc2626",
  },
  cancelZoneTitle: {
    fontSize: 28,
    fontWeight: "800",
    color: "#ffffff",
  },
  cancelZoneSubtitle: {
    marginTop: 6,
    fontSize: 14,
    color: "rgba(255,255,255,0.8)",
  },
  toast: {
    position: "absolute",
    bottom: 100,
    left: 20,
    right: 20,
    backgroundColor: "#1e293b",
    padding: 12,
    borderRadius: 12,
    zIndex: 9999,
  },
  toastText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "600",
    textAlign: "center",
  },
  inputBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingTop: 8,
    backgroundColor: "#ffffff",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#e2e8f0",
  },
  iconBtn: {
    width: 36,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnDisabled: {
    opacity: 0.4,
  },
  limitBanner: {
    backgroundColor: "#f0fdf4",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderTopWidth: 0.5,
    borderTopColor: "#e2e8f0",
  },
  limitBannerExpired: {
    backgroundColor: "#fee2e2",
  },
  limitBannerText: {
    fontSize: 12,
    color: "#15803d",
    textAlign: "center",
    fontWeight: "500",
  },
  limitBannerTextExpired: {
    color: "#dc2626",
  },
  aiToggleBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#f0fdf4",
    borderWidth: 0.5,
    borderColor: "#86efac",
    alignItems: "center",
    justifyContent: "center",
  },
  aiToggleBtnActive: {
    backgroundColor: "#15803d",
  },
  aiToggleBtnText: {
    fontSize: 14,
    color: "#15803d",
  },
  aiToggleBtnTextActive: {
    color: "#ffffff",
  },
  aiPanel: {
    backgroundColor: "#ffffff",
    borderTopWidth: 0.5,
    borderTopColor: "#e2e8f0",
    padding: 10,
  },
  aiPanelHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  aiPanelHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  aiIconDot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: "#15803d",
    alignItems: "center",
    justifyContent: "center",
  },
  aiIconDotText: {
    color: "#ffffff",
    fontSize: 9,
    fontWeight: "700",
  },
  aiPanelLabel: {
    fontSize: 11,
    color: "#15803d",
    fontWeight: "600",
  },
  aiLoadingText: {
    color: "#94a3b8",
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 8,
  },
  aiSuggestionsList: {
    gap: 6,
  },
  aiSuggestionPill: {
    backgroundColor: "#f0fdf4",
    borderWidth: 0.5,
    borderColor: "#86efac",
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  aiSuggestionText: {
    fontSize: 12,
    color: "#15803d",
  },
  input: {
    flex: 1,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    backgroundColor: "#f8fafc",
    paddingHorizontal: 14,
    fontSize: 16,
    color: "#0f172a",
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: ACCENT_GREEN,
    alignItems: "center",
    justifyContent: "center",
  },
  sendPlaceholder: {
    width: 40,
    height: 40,
  },
  sendBtnPressed: {
    opacity: 0.9,
  },
  inputCenter: {
    flex: 1,
    minHeight: 40,
    justifyContent: "center",
    alignItems: "center",
  },
  holdToTalkPill: {
    backgroundColor: ACCENT_GREEN,
    borderRadius: 20,
    paddingHorizontal: 20,
  },
  holdToTalkText: {
    fontSize: 15,
    fontWeight: "700",
    color: "#ffffff",
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.45)",
    justifyContent: "flex-end",
  },
  sheetBackdropPress: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    backgroundColor: "#ffffff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingTop: 8,
  },
  sheetOption: {
    paddingVertical: 18,
    paddingHorizontal: 20,
    width: "100%",
  },
  sheetOptionBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#e2e8f0",
  },
  sheetOptionText: {
    fontSize: 17,
    fontWeight: "600",
    color: "#0f172a",
    textAlign: "center",
  },
  sheetOptionDestructive: {
    color: "#dc2626",
  },
  sheetOptionPrimary: {
    color: "#2563eb",
  },
  sheetCancel: {
    paddingVertical: 18,
    paddingHorizontal: 20,
    marginTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#e2e8f0",
  },
  sheetCancelText: {
    fontSize: 17,
    fontWeight: "600",
    color: "#64748b",
    textAlign: "center",
  },
  fullImageBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.92)",
    justifyContent: "center",
    alignItems: "center",
  },
  fullImage: {
    width: "100%",
    height: "80%",
  },
  fullImageClose: {
    position: "absolute",
    top: 56,
    right: 20,
    padding: 8,
  },
});
