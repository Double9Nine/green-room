import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { LinearGradient } from "expo-linear-gradient";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
    Animated,
    Dimensions,
    FlatList,
    NativeScrollEvent,
    NativeSyntheticEvent,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    Text,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
    getSortedPlayersForSport,
    type MatchPlayer,
} from "@/constants/matchPlayers";
import { getMatchSport } from "@/constants/matchSports";
import { scoreCandidate, type MatchFilters } from '@/lib/matchScoring';
import { supabase } from '@/lib/supabase';

const { width, height } = Dimensions.get("window");
const CARD_WIDTH = width * 0.86;
const CARD_HEIGHT = Math.min(height * 0.62, 540);
const CARD_MARGIN = width * 0.03;
const SNAP_INTERVAL = CARD_WIDTH + CARD_MARGIN;
const SIDE_PADDING = (width - CARD_WIDTH) / 2;

type ProPackItem = { id: "pro-pack"; isProPack: true };
type ListItem = Player | ProPackItem;
function isProPackItem(item: ListItem): item is ProPackItem {
  return "isProPack" in item;
}

const AnimatedFlatList = Animated.createAnimatedComponent(FlatList<ListItem>);

const GOLD = "#d4af37";
const DARK_GREEN = "#052e16";

const TABS = [
  { name: "Match", icon: "tennisball-outline", route: "/(tabs)/match" },
  { name: "Explore", icon: "compass-outline", route: "/(tabs)/explore" },
  { name: "Chat", icon: "chatbubble-outline", route: "/(tabs)/chat" },
  { name: "Profile", icon: "person-outline", route: "/(tabs)/profile" },
] as const;
const BG_GRADIENT = ["#052e16", "#14532d", "#166534"] as const;
const CARD_GRADIENT = ["#064e3b", "#065f46", "#047857"] as const;

const SPARKLE_POSITIONS = [
  { left: "8%", top: "6%", size: 5, baseOpacity: 0.25 },
  { left: "78%", top: "10%", size: 4, baseOpacity: 0.18 },
  { left: "42%", top: "14%", size: 3, baseOpacity: 0.3 },
  { left: "18%", top: "28%", size: 4, baseOpacity: 0.15 },
  { left: "88%", top: "32%", size: 5, baseOpacity: 0.22 },
  { left: "55%", top: "42%", size: 3, baseOpacity: 0.2 },
  { left: "6%", top: "52%", size: 4, baseOpacity: 0.28 },
  { left: "72%", top: "58%", size: 3, baseOpacity: 0.16 },
  { left: "32%", top: "68%", size: 5, baseOpacity: 0.24 },
  { left: "92%", top: "72%", size: 4, baseOpacity: 0.19 },
];

type Player = MatchPlayer;

const AVAIL_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const AVAIL_TIMES = ['Morning', 'Afternoon', 'Evening']

function formatAvailability(keys: string[]): string {
  if (!keys || keys.length === 0) return '—'
  return keys.map(key => {
    const [dayStr, timeStr] = key.split('-')
    const day = AVAIL_DAYS[parseInt(dayStr)] ?? ''
    const time = AVAIL_TIMES[parseInt(timeStr)] ?? ''
    return `${day} ${time}`
  }).join(', ')
}

const SKIPPED_KEY = "skippedPlayers";
const MESSAGED_KEY = "messagedPlayers";
const EXPIRED_KEY = "expiredMatches";
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

function getLevelLabel(skill: string) {
  const s = skill.toLowerCase();
  if (s.includes("expert") || s.includes("scratch") || s.includes("semi-pro")) {
    return "EXPERT";
  }
  if (s.includes("advanced")) return "ADVANCED";
  if (s.includes("intermediate") || s.includes("recreational")) {
    return "INTERMEDIATE";
  }
  return "BEGINNER";
}

function parseSportDisplay(sportLabel: string, sportId: string) {
  const emojiMatch = sportLabel.match(/([\u{1F300}-\u{1FAFF}])/u);
  const namePart = sportLabel.replace(/([\u{1F300}-\u{1FAFF}])/gu, "").trim();
  if (emojiMatch && namePart) {
    return { name: namePart, emoji: emojiMatch[1] };
  }
  const fromId = getMatchSport(sportId);
  if (fromId) {
    return { name: fromId.name, emoji: fromId.emoji };
  }
  return { name: sportLabel || "Sport", emoji: "🎯" };
}

function SparkleDot({
  left,
  top,
  size,
  baseOpacity,
  delay,
}: {
  left: string;
  top: string;
  size: number;
  baseOpacity: number;
  delay: number;
}) {
  const twinkle = useRef(new Animated.Value(baseOpacity)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(delay),
        Animated.timing(twinkle, {
          toValue: Math.min(baseOpacity + 0.15, 0.45),
          duration: 900 + delay,
          useNativeDriver: true,
        }),
        Animated.timing(twinkle, {
          toValue: baseOpacity * 0.6,
          duration: 900 + delay,
          useNativeDriver: true,
        }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [baseOpacity, delay, twinkle]);

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left,
        top,
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: "#ffffff",
        opacity: twinkle,
      }}
    />
  );
}

function SparkleBackground({ children }: { children: ReactNode }) {
  return (
    <LinearGradient
      colors={[...BG_GRADIENT]}
      style={styles.gradientRoot}
      start={{ x: 0.5, y: 0 }}
      end={{ x: 0.5, y: 1 }}
    >
      {SPARKLE_POSITIONS.map((s, i) => (
        <SparkleDot key={i} {...s} delay={i * 120} />
      ))}
      {children}
    </LinearGradient>
  );
}

function DiagonalStripeOverlay() {
  return (
    <View style={styles.stripeOverlay} pointerEvents="none">
      {Array.from({ length: 24 }).map((_, i) => (
        <View
          key={i}
          style={[
            styles.stripeLine,
            { top: i * 14 - 40 },
          ]}
        />
      ))}
    </View>
  );
}

function CornerDiamond({ style }: { style: object }) {
  return <View style={[styles.cornerDiamond, style]} />;
}

type PlayerCardProps = {
  player: Player;
  sportName: string;
  sportEmoji: string;
  featured: boolean;
  onMessageAndPlan: () => void;
  onSkip: () => void;
};

function PlayerCard({
  player,
  sportName,
  sportEmoji,
  featured,
  onMessageAndPlan,
  onSkip,
}: PlayerCardProps) {
  const levelLabel = getLevelLabel(player.skill);

  return (
    <View
      style={[
        styles.cardOuter,
        { width: CARD_WIDTH, minHeight: CARD_HEIGHT },
        featured && styles.cardOuterFeatured,
      ]}
    >
      <View
        style={[
          styles.cardGoldFrame,
          { width: CARD_WIDTH, minHeight: CARD_HEIGHT },
        ]}
      >
        <LinearGradient
          colors={[...CARD_GRADIENT]}
          style={styles.cardGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
        >
          <View style={styles.cardInnerBorder}>
            <DiagonalStripeOverlay />
            <CornerDiamond style={styles.diamondTL} />
            <CornerDiamond style={styles.diamondTR} />
            <CornerDiamond style={styles.diamondBL} />
            <CornerDiamond style={styles.diamondBR} />

            <View style={styles.cardBanner}>
              <Text style={styles.cardBannerText}>GREEN ROOM PLAYER CARD</Text>
            </View>

            <View style={styles.cardBody}>
              {player.matchScore >= 85 ? (
                <View style={styles.matchBadgeGreat}>
                  <Text style={styles.matchBadgeGreatText}>⭐ GREAT MATCH</Text>
                </View>
              ) : player.matchScore >= 70 ? (
                <View style={styles.matchBadgeGood}>
                  <Text style={styles.matchBadgeGoodText}>✓ GOOD MATCH</Text>
                </View>
              ) : null}

              <View style={styles.sportHeaderRow}>
                <Text style={styles.sportTitle} numberOfLines={2}>
                  {sportEmoji} {sportName.toUpperCase()}
                </Text>
                <View style={styles.levelBadge}>
                  <Text style={styles.levelBadgeText}>{levelLabel}</Text>
                </View>
              </View>
              <View style={styles.goldDivider} />

              <View style={styles.photoSection}>
                <View style={styles.photoCircle}>
                  <Ionicons name="person" size={40} color={GOLD} />
                </View>
                <Text style={styles.playerName}>{player.name.toUpperCase()}</Text>
                <Text style={styles.playerMeta}>
                  {[
                    player.age,
                    player.gender === 'Male' ? '♂ M' : player.gender === 'Female' ? '♀ F' : null,
                    player.location,
                  ].filter(Boolean).join(' | ')}
                </Text>
              </View>

              <View style={styles.goldDivider} />

              <View style={styles.statsSection}>
                <StatRow icon="🎯" label="Skill" value={player.skill} />
                <StatRow icon="📅" label="Avail" value={player.availability} />
                <PlayerPurposeAndTags player={player} />
              </View>

              <View style={styles.matchReasonsRow}>
                {player.matchReasons.map((reason, index) => (
                  <View key={index} style={styles.matchReasonPill}>
                    <Text style={styles.matchReasonText}>{reason}</Text>
                  </View>
                ))}
              </View>

              <View style={styles.cardActions}>
                <Pressable
                  style={[styles.actionBtn, styles.messagePlanBtn]}
                  onPress={onMessageAndPlan}
                >
                  <Text style={styles.messagePlanBtnText}>Message & Plan</Text>
                </Pressable>
                <Pressable
                  style={[styles.actionBtn, styles.skipBtn]}
                  onPress={onSkip}
                >
                  <Text style={styles.skipBtnText}>SKIP</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </LinearGradient>
      </View>
    </View>
  );
}

function StatRow({
  icon,
  label,
  value,
}: {
  icon: string;
  label: string;
  value: string;
}) {
  return (
    <Text style={styles.statLine} numberOfLines={2}>
      <Text style={styles.statLabel}>
        {icon} {label}:{" "}
      </Text>
      <Text style={styles.statValue}>{value}</Text>
    </Text>
  );
}

function formatTagsLine(tags: string[]) {
  if (tags.length === 0) return "—";
  const visible = tags.slice(0, 2);
  const line = visible.join(" • ");
  if (tags.length > 2) {
    return `${line} • +${tags.length - 2} more`;
  }
  return line;
}

function PlayerPurposeAndTags({ player }: { player: Player }) {
  const visibleTags = player.tags.slice(0, 2);
  const extraTagCount = Math.max(0, player.tags.length - visibleTags.length);

  return (
    <View style={styles.profileFieldsSection}>
      <Text style={styles.fieldHeading}>Purpose</Text>
      <View style={styles.purposePill}>
        <Text style={styles.purposePillText} numberOfLines={2}>
          {player.purpose || "—"}
        </Text>
      </View>

      <Text style={styles.fieldHeading}>Vibe</Text>
      {visibleTags.length > 0 ? (
        <View style={styles.tagsRow}>
          {visibleTags.map((tag) => (
            <View key={tag} style={styles.tagPill}>
              <Text style={styles.tagPillText} numberOfLines={1}>
                {tag}
              </Text>
            </View>
          ))}
          {extraTagCount > 0 ? (
            <Text style={styles.moreTagsText}>+{extraTagCount} more</Text>
          ) : null}
        </View>
      ) : (
        <Text style={styles.statLine}>
          <Text style={styles.statValue}>{formatTagsLine(player.tags)}</Text>
        </Text>
      )}
    </View>
  );
}

type AnimatedPlayerCardProps = Omit<PlayerCardProps, "onSkip"> & {
  index: number;
  scrollX: Animated.Value;
  onRemoveComplete: (id: number) => void;
};

function AnimatedPlayerCard({
  index,
  scrollX,
  onRemoveComplete,
  ...cardProps
}: AnimatedPlayerCardProps) {
  const { player } = cardProps;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(36)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const skipScale = useRef(new Animated.Value(1)).current;

  const inputRange = [
    (index - 1) * SNAP_INTERVAL,
    index * SNAP_INTERVAL,
    (index + 1) * SNAP_INTERVAL,
  ];

  const carouselScale = scrollX.interpolate({
    inputRange,
    outputRange: [0.82, 1.08, 0.82],
    extrapolate: "clamp",
  });

  const scale = Animated.multiply(carouselScale, skipScale);

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 480,
        delay: index * 90,
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 520,
        delay: index * 90,
        useNativeDriver: true,
      }),
    ]).start();
  }, [index, opacity, translateY]);

  const handleSkip = () => {
    Animated.parallel([
      Animated.timing(translateX, {
        toValue: -140,
        duration: 300,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }),
      Animated.timing(skipScale, {
        toValue: 0.88,
        duration: 300,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) onRemoveComplete(player.id);
    });
  };

  return (
    <Animated.View
      style={{
        width: CARD_WIDTH,
        transform: [{ translateX }, { translateY }],
        opacity,
      }}
    >
      <Animated.View style={{ transform: [{ scale }] }}>
        <PlayerCard {...cardProps} onSkip={handleSkip} />
      </Animated.View>
    </Animated.View>
  );
}

export default function MatchResultsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    sport?: string;
    sportLabel?: string;
    sportScene?: string;
    skillLevels?: string;
    userSkillLevel?: string;
    availability?: string;
    ageRange?: string;
    genderPreference?: string;
    purpose?: string;
    userLat?: string;
    userLng?: string;
  }>();

  const [players, setPlayers] = useState<Player[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [userPurpose, setUserPurpose] = useState("");
  const [userTags, setUserTags] = useState<string[]>([]);
  const scrollX = useRef(new Animated.Value(0)).current;
  const listRef = useRef<FlatList<ListItem>>(null);

  useEffect(() => {
    const loadAndFilter = async () => {
      const raw = await AsyncStorage.getItem(SKIPPED_KEY)
      const skipped = raw ? JSON.parse(raw) : {}
      const messagedRaw = await AsyncStorage.getItem(MESSAGED_KEY)
      const messaged = messagedRaw ? JSON.parse(messagedRaw) : {}
      const expiredRaw = await AsyncStorage.getItem(EXPIRED_KEY)
      const expired = expiredRaw ? JSON.parse(expiredRaw) : {}
      const now = Date.now()
      const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000

      // Parse filter params
      const sportId = typeof params.sport === 'string' ? params.sport : 'tennis'
      const skillLevels: string[] = params.skillLevels ? JSON.parse(params.skillLevels) : []
      const availability: string[] = params.availability ? JSON.parse(params.availability) : []
      const ageRangeArr: string[] = params.ageRange ? JSON.parse(params.ageRange) : ['18-99']
      const genderPreference: string[] = params.genderPreference ? JSON.parse(params.genderPreference) : []
      const purposeArr: string[] = params.purpose ? JSON.parse(params.purpose) : []
      const userLat = params.userLat ? parseFloat(params.userLat) : null
      const userLng = params.userLng ? parseFloat(params.userLng) : null
      const maxDistance = 25

      // Parse age range
      const ageRangeParts = (ageRangeArr[0] ?? '18-99').split('-').map(Number)
      const minAge = ageRangeParts[0] ?? 18
      const maxAge = ageRangeParts[1] ?? 99

      // Get user profile for tags
      const profileRaw = await AsyncStorage.getItem('userProfile')
      const userProfile = profileRaw ? JSON.parse(profileRaw) : {}
      const userTags: string[] = userProfile.tags ?? []
        const userSkillLevel: string = params.userSkillLevel ?? userProfile.skillLevel ?? ''

      try {
        const { data: { user } } = await supabase.auth.getUser()

        if (user) {
          // 1. find everyone who plays this sport (per-sport level)
          const { data: sportRows } = await supabase
            .from('profile_sports')
            .select('user_id, skill_level')
            .eq('sport', sportId)
            .neq('user_id', user.id)

          const levelByUser: Record<string, string> = {}
          for (const r of sportRows ?? []) {
            levelByUser[r.user_id] = r.skill_level
          }
          const candidateIds = Object.keys(levelByUser)

          // 2. load shared profile info for those users
          const { data: profileRows } = candidateIds.length > 0
            ? await supabase.from('profiles').select('*').in('id', candidateIds)
            : { data: [] as any[] }

          // 3. use the sport-specific level as skill_level
          const candidates = (profileRows ?? []).map((p: any) => ({
            ...p,
            skill_level: levelByUser[p.id] ?? p.skill_level,
          }))


          if (candidates && candidates.length > 0) {
            const filters: MatchFilters = {
              sport: sportId,
              skillLevelPreference: skillLevels[0] ?? 'Any level',
              userSkillLevel,
              availability,
              genderPreference,
              purpose: purposeArr,
              userTags,
              userLat,
              userLng,
              maxDistance,
            }

            const scored: Player[] = []

            for (const candidate of candidates) {
              // Skip if recently messaged (unless expired)
              if (messaged[candidate.id]) {
                const expiredAt = expired[candidate.id]
                if (!expiredAt) continue
                if (now - expiredAt < THREE_DAYS_MS) continue
              }

              // Skip if recently skipped
              const skippedAt = skipped[candidate.id]
              if (skippedAt && now - skippedAt <= THREE_DAYS_MS) continue

              // Age filter
              const candidateAge = candidate.age ?? 25
              if (candidateAge < minAge || candidateAge > maxAge) continue

              // Parse availability safely (Supabase may return string or array)
              const availArray: string[] = Array.isArray(candidate.availability)
                ? candidate.availability
                : typeof candidate.availability === 'string'
                  ? (() => { try { return JSON.parse(candidate.availability) } catch { return [] } })()
                  : []

              // Score the candidate with parsed availability
              const result = scoreCandidate({ ...candidate, availability: availArray }, filters)
              if (!result) continue
              if (result.score < 50) continue

              scored.push({
                id: candidate.id,
                name: candidate.name ?? 'Player',
                age: candidateAge,
                location: candidate.location ?? '',
                skill: candidate.skill_level ?? '',
                availability: formatAvailability(availArray),
                purpose: candidate.purpose ?? '',
                tags: candidate.tags ?? [],
                photo: candidate.photo_url ?? null,
                gamesPlayed: candidate.games_played ?? 0,
                matchScore: result.score,
                matchReasons: result.reasons,
                gender: candidate.gender ?? undefined,
              })
            }

            const genderPref = genderPreference[0] ?? ''
            scored.sort((a, b) => {
              if (genderPref === 'Prefer Women' || genderPref === 'Prefer Men') {
                const preferredGender = genderPref === 'Prefer Women' ? 'Female' : 'Male'
                const aMatch = a.gender === preferredGender
                const bMatch = b.gender === preferredGender
                if (aMatch && !bMatch) return -1
                if (!aMatch && bMatch) return 1
              }
              return b.matchScore - a.matchScore
            })

            if (scored.length > 0) {
              setPlayers(scored)
              return
            }
          }
        }
      } catch (err) {
      }

      // Fallback to dummy players
      const validSkipped = Object.fromEntries(
        Object.entries(skipped).filter(
          ([, time]) => now - (time as number) <= THREE_DAYS_MS
        )
      )
      await AsyncStorage.setItem(SKIPPED_KEY, JSON.stringify(validSkipped))

      const sortedPlayers = getSortedPlayersForSport(sportId)
      let updatedMessaged = { ...messaged }
      let messagedChanged = false
      const filtered: Player[] = []

      for (const player of sortedPlayers) {
        const skippedAt = validSkipped[player.id]
        if (skippedAt) continue
        if (messaged[player.id]) {
          const expiredAt = expired[player.id]
          if (!expiredAt) continue
          if (Date.now() - expiredAt < THREE_DAYS_MS) continue
          delete updatedMessaged[player.id]
          messagedChanged = true
          await AsyncStorage.removeItem(`matchLimit_${player.name}`)
          const expiredRaw2 = await AsyncStorage.getItem(EXPIRED_KEY)
          const expiredData = expiredRaw2 ? JSON.parse(expiredRaw2) : {}
          delete expiredData[player.id]
          await AsyncStorage.setItem(EXPIRED_KEY, JSON.stringify(expiredData))
          filtered.push(player)
          continue
        }
        filtered.push(player)
      }

      if (messagedChanged) {
        await AsyncStorage.setItem(MESSAGED_KEY, JSON.stringify(updatedMessaged))
      }

      setPlayers(filtered)
    }
    void loadAndFilter()
  }, [params.sport, params.skillLevels, params.availability, params.ageRange, params.genderPreference, params.purpose, params.userLat, params.userLng])

  useEffect(() => {
    const saveSession = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      await AsyncStorage.setItem(
        "lastMatchSession",
        JSON.stringify({
          sport: params.sport,
          sportLabel: params.sportLabel,
          userId: user?.id,
          timestamp: Date.now(),
        })
      );
    };
    void saveSession();
  }, [params.sport]);

  useEffect(() => {
    void AsyncStorage.getItem("userProfile").then((val) => {
      if (val) {
        const p = JSON.parse(val) as { purpose?: string; tags?: string[] };
        setUserPurpose(p.purpose || "");
        setUserTags(Array.isArray(p.tags) ? p.tags : []);
      }
    });
  }, []);

  const listData: ListItem[] = useMemo(
    () => [
      ...players.slice(0, 2),
      { id: "pro-pack" as const, isProPack: true as const },
      ...players.slice(2),
    ],
    [players]
  );

  const snapOffsets = useMemo(
    () => listData.map((_, i) => i * SNAP_INTERVAL),
    [listData.length]
  );

  const sportDisplay = useMemo(
    () =>
      parseSportDisplay(
        params.sportLabel ?? "",
        typeof params.sport === "string" ? params.sport : ""
      ),
    [params.sportLabel, params.sport]
  );

  const selectedSportEmoji = sportDisplay.emoji;

  const saveMessaged = async (playerId: number | string) => {
    const { data: { user } } = await supabase.auth.getUser()

    // Always save to AsyncStorage for local UI
    const raw = await AsyncStorage.getItem(MESSAGED_KEY)
    const messaged = raw ? JSON.parse(raw) : {}
    messaged[playerId] = Date.now()
    await AsyncStorage.setItem(MESSAGED_KEY, JSON.stringify(messaged))

    // Also save to Supabase
    if (user) {
      await supabase.from('messaged_players').upsert({
        user_id: user.id,
        messaged_user_id: String(playerId),
        messaged_at: Date.now(),
      })
    }
  };

  const openChat = useCallback(
    async (player: Player) => {
      await saveMessaged(player.id);
      setPlayers((prev) => prev.filter((p) => p.id !== player.id));
      router.push({
        pathname: "/chat-conversation",
        params: {
          playerId: String(player.id),
          playerName: player.name,
          playerAge: String(player.age),
          playerLocation: player.location,
          playerSkill: player.skill,
          playerPurpose: player.purpose,
          playerGamesPlayed: String(player.gamesPlayed),
          sportEmoji: selectedSportEmoji,
        },
      });
    },
    [router, selectedSportEmoji]
  );

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const x = e.nativeEvent.contentOffset.x;
      const index = Math.round(x / SNAP_INTERVAL);
      const clamped = Math.max(0, Math.min(index, listData.length - 1));
      if (clamped !== activeIndex) setActiveIndex(clamped);
    },
    [activeIndex, listData.length]
  );

  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { x: scrollX } } }], {
        useNativeDriver: true,
        listener: handleScroll,
      }),
    [scrollX, handleScroll]
  );

  const handleSkip = async (playerId: number | string) => {
    const raw = await AsyncStorage.getItem(SKIPPED_KEY);
    const skipped = raw ? JSON.parse(raw) : {};

    skipped[playerId] = Date.now();

    await AsyncStorage.setItem(SKIPPED_KEY, JSON.stringify(skipped));

    const { data: { user } } = await supabase.auth.getUser()
    if (user) {
      await supabase.from('skipped_players').upsert({
        user_id: user.id,
        skipped_user_id: String(playerId),
        skipped_at: Date.now(),
      })
    }

    setPlayers((prev) => prev.filter((p) => p.id !== playerId));
  };

  useEffect(() => {
    if (listData.length === 0) return;
    if (activeIndex >= listData.length) {
      setActiveIndex(Math.max(0, listData.length - 1));
    }
  }, [listData.length, activeIndex]);

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: () => (
            <Pressable
              onPress={async () => {
                await AsyncStorage.removeItem("lastMatchSession");
                router.dismissAll();
                router.replace("/(tabs)/match");
              }}
              style={styles.headerBack}
            >
              <Ionicons name="chevron-back" size={24} color={GOLD} />
              <Text style={styles.headerBackText}>Back</Text>
            </Pressable>
          ),
          title: "",
          headerTitle: () => null,
          headerTintColor: GOLD,
          headerStyle: { backgroundColor: DARK_GREEN },
        }}
      />
      <SparkleBackground>
        <View style={styles.screenInner}>
          <View style={styles.topBar}>
            <Text style={styles.pageTitle}>MY MATCHES</Text>
            <Text style={styles.matchCount}>
              {players.length} Players Matched
            </Text>
          </View>

          {players.length === 0 ? (
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>No players left to show</Text>
            </View>
          ) : (
            <View style={styles.carouselWrap}>
              <AnimatedFlatList
                ref={listRef}
                data={listData}
                keyExtractor={(item) =>
                  isProPackItem(item) ? "pro-pack" : String(item.id)
                }
                extraData={activeIndex}
                horizontal
                showsHorizontalScrollIndicator={false}
                snapToOffsets={snapOffsets}
                decelerationRate="fast"
                disableIntervalMomentum
                onScroll={onScroll}
                scrollEventThrottle={16}
                style={{ width }}
                contentContainerStyle={{
                  paddingHorizontal: SIDE_PADDING,
                  paddingVertical: 20,
                  paddingBottom: 120,
                  alignItems: "center",
                }}
                ItemSeparatorComponent={() => (
                  <View style={{ width: CARD_MARGIN }} />
                )}
                renderItem={({ item, index }) => {
                  if (isProPackItem(item)) {
                    const inputRange = [
                      (index - 1) * SNAP_INTERVAL,
                      index * SNAP_INTERVAL,
                      (index + 1) * SNAP_INTERVAL,
                    ];
                    const carouselScale = scrollX.interpolate({
                      inputRange,
                      outputRange: [0.82, 1.08, 0.82],
                      extrapolate: "clamp",
                    });
                    return (
                      <Animated.View
                        style={{
                          width: CARD_WIDTH,
                          minHeight: CARD_HEIGHT,
                          transform: [{ scale: carouselScale }],
                        }}
                      >
                        <Pressable
                          onPress={() =>
                            router.push({
                              pathname: "/pro-pack-opening",
                              params: { sport: params.sport || "tennis" },
                            })
                          }
                          style={{ width: CARD_WIDTH, minHeight: CARD_HEIGHT }}
                        >
                          <LinearGradient
                            colors={["#6b4900", "#c8980a", "#d4af37"]}
                            style={[
                              styles.cardGradient,
                              {
                                width: CARD_WIDTH,
                                minHeight: CARD_HEIGHT,
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 14,
                              },
                            ]}
                            start={{ x: 0, y: 0 }}
                            end={{ x: 1, y: 1 }}
                          >
                            <View
                              style={{
                                width: 60,
                                height: 60,
                                borderRadius: 30,
                                backgroundColor: "rgba(5,46,22,0.3)",
                                borderWidth: 2,
                                borderColor: "#052e16",
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                            >
                              <Ionicons
                                name="lock-closed"
                                size={26}
                                color="#052e16"
                              />
                            </View>
                            <Text
                              style={{
                                color: "#052e16",
                                fontSize: 15,
                                fontWeight: "800",
                                textAlign: "center",
                                paddingHorizontal: 16,
                              }}
                            >
                              Play with a Pro
                            </Text>
                            <Text
                              style={{
                                color: "#3d2a00",
                                fontSize: 11,
                                textAlign: "center",
                                paddingHorizontal: 20,
                                lineHeight: 16,
                              }}
                            >
                              Unlock ATP pros & celebrities in your sport
                            </Text>
                            <View
                              style={{
                                backgroundColor: "#052e16",
                                borderRadius: 20,
                                paddingHorizontal: 18,
                                paddingVertical: 9,
                              }}
                            >
                              <Text
                                style={{
                                  color: "#d4af37",
                                  fontSize: 12,
                                  fontWeight: "800",
                                }}
                              >
                                Open Pro Pack ★
                              </Text>
                            </View>
                          </LinearGradient>
                        </Pressable>
                      </Animated.View>
                    );
                  }
                  return (
                    <AnimatedPlayerCard
                      index={index}
                      scrollX={scrollX}
                      player={item}
                      sportName={sportDisplay.name}
                      sportEmoji={sportDisplay.emoji}
                      featured={index === activeIndex}
                      onMessageAndPlan={() => void openChat(item)}
                      onRemoveComplete={(id) => void handleSkip(id)}
                    />
                  );
                }}
              />
            </View>
          )}
        </View>

        <View
          style={[
            styles.tabBar,
            { paddingBottom: Math.max(insets.bottom, 16) },
          ]}
        >
          {TABS.map((tab) => (
            <Pressable
              key={tab.name}
              onPress={() => router.push(tab.route)}
              style={styles.tabBarItem}
            >
              <Ionicons
                name={tab.icon as keyof typeof Ionicons.glyphMap}
                size={24}
                color={GOLD}
              />
              <Text style={styles.tabBarLabel}>{tab.name}</Text>
            </Pressable>
          ))}
        </View>
      </SparkleBackground>
    </>
  );
}

const styles = StyleSheet.create({
  gradientRoot: {
    flex: 1,
  },
  screenInner: {
    flex: 1,
  },
  tabBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: DARK_GREEN,
    paddingTop: 12,
    borderTopWidth: 0.5,
    borderTopColor: "rgba(212,175,55,0.3)",
    flexDirection: "row",
    justifyContent: "space-around",
    alignItems: "center",
  },
  tabBarItem: {
    alignItems: "center",
    gap: 4,
  },
  tabBarLabel: {
    color: GOLD,
    fontSize: 10,
    fontWeight: "600",
  },
  headerBack: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  headerBackText: {
    color: GOLD,
    fontSize: 16,
    fontWeight: "600",
  },
  topBar: {
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 4,
    minHeight: height * 0.08,
  },
  pageTitle: {
    textAlign: "center",
    fontSize: 28,
    fontWeight: "900",
    color: GOLD,
    marginTop: 4,
  },
  matchCount: {
    textAlign: "center",
    fontSize: 14,
    fontWeight: "600",
    color: GOLD,
    marginTop: 6,
  },
  carouselWrap: {
    width,
    alignSelf: "center",
    marginTop: height * 0.02,
  },
  emptyWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  emptyText: {
    color: "#bbf7d0",
    fontSize: 16,
  },
  cardOuter: {
    alignItems: "center",
    justifyContent: "center",
  },
  cardOuterFeatured: {
    ...Platform.select({
      ios: {
        shadowColor: GOLD,
        shadowOffset: { width: 0, height: 0 },
        shadowOpacity: 0.6,
        shadowRadius: 20,
      },
      android: {
        elevation: 12,
      },
      default: {},
    }),
  },
  cardGoldFrame: {
    borderRadius: 20,
    borderWidth: 2,
    borderColor: GOLD,
    overflow: "hidden",
  },
  cardGradient: {
    borderRadius: 18,
    overflow: "hidden",
    minHeight: CARD_HEIGHT,
  },
  cardInnerBorder: {
    flex: 1,
    margin: 2,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#86efac",
    overflow: "hidden",
    minHeight: CARD_HEIGHT - 4,
  },
  stripeOverlay: {
    ...StyleSheet.absoluteFillObject,
    overflow: "hidden",
    opacity: 1,
  },
  stripeLine: {
    position: "absolute",
    left: -80,
    width: 420,
    height: 1,
    backgroundColor: "#ffffff",
    opacity: 0.05,
    transform: [{ rotate: "-42deg" }],
  },
  cornerDiamond: {
    position: "absolute",
    width: 8,
    height: 8,
    backgroundColor: GOLD,
    transform: [{ rotate: "45deg" }],
    zIndex: 3,
  },
  diamondTL: { top: 36, left: 10 },
  diamondTR: { top: 36, right: 10 },
  diamondBL: { bottom: 12, left: 10 },
  diamondBR: { bottom: 12, right: 10 },
  cardBanner: {
    backgroundColor: DARK_GREEN,
    paddingVertical: 6,
    paddingHorizontal: 8,
    alignItems: "center",
    zIndex: 2,
  },
  cardBannerText: {
    fontSize: 8,
    fontWeight: "800",
    color: GOLD,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  cardBody: {
    flex: 1,
    padding: 14,
    paddingTop: 12,
    justifyContent: "space-between",
  },
  matchBadgeGreat: {
    backgroundColor: "rgba(212,175,55,0.2)",
    borderWidth: 0.5,
    borderColor: GOLD,
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignSelf: "center",
    marginBottom: 6,
  },
  matchBadgeGreatText: {
    color: GOLD,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  matchBadgeGood: {
    backgroundColor: "rgba(134,239,172,0.15)",
    borderWidth: 0.5,
    borderColor: "#86efac",
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 3,
    alignSelf: "center",
    marginBottom: 6,
  },
  matchBadgeGoodText: {
    color: "#86efac",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  matchReasonsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    justifyContent: "center",
    marginVertical: 6,
  },
  matchReasonPill: {
    backgroundColor: "rgba(6,78,59,0.8)",
    borderWidth: 0.5,
    borderColor: "rgba(134,239,172,0.4)",
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  matchReasonText: {
    color: "#86efac",
    fontSize: 9,
    fontWeight: "600",
  },
  sportHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 8,
  },
  sportTitle: {
    flex: 1,
    fontSize: 22,
    fontWeight: "800",
    color: "#ffffff",
    letterSpacing: 0.5,
  },
  levelBadge: {
    backgroundColor: GOLD,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    marginTop: 2,
  },
  levelBadgeText: {
    fontSize: 8,
    fontWeight: "800",
    color: DARK_GREEN,
    letterSpacing: 0.3,
  },
  goldDivider: {
    height: 1,
    backgroundColor: GOLD,
    opacity: 0.65,
    marginVertical: 10,
  },
  photoSection: {
    alignItems: "center",
  },
  photoCircle: {
    width: 90,
    height: 90,
    borderRadius: 45,
    backgroundColor: "#065f46",
    borderWidth: 2,
    borderColor: GOLD,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 10,
  },
  playerName: {
    fontSize: 18,
    fontWeight: "800",
    color: "#ffffff",
    letterSpacing: 0.8,
    textTransform: "uppercase",
    marginBottom: 4,
    textShadowColor: GOLD,
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  playerMeta: {
    fontSize: 12,
    fontStyle: "italic",
    color: GOLD,
    textAlign: "center",
  },
  statsSection: {
    gap: 6,
    marginBottom: 12,
  },
  statLine: {
    fontSize: 13,
    lineHeight: 19,
  },
  statLabel: {
    color: GOLD,
    fontWeight: "700",
  },
  statValue: {
    color: "#ffffff",
    fontWeight: "500",
  },
  profileFieldsSection: {
    gap: 6,
    marginTop: 2,
  },
  fieldHeading: {
    fontSize: 12,
    fontWeight: "700",
    color: GOLD,
  },
  purposePill: {
    alignSelf: "flex-start",
    backgroundColor: "rgba(212, 175, 55, 0.22)",
    borderWidth: 1,
    borderColor: GOLD,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: "100%",
  },
  purposePillText: {
    fontSize: 11,
    fontWeight: "800",
    color: GOLD,
  },
  tagsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  tagPill: {
    backgroundColor: "rgba(255, 255, 255, 0.12)",
    borderWidth: 1,
    borderColor: "rgba(212, 175, 55, 0.55)",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: "48%",
  },
  tagPillText: {
    fontSize: 10,
    fontWeight: "700",
    color: "#ffffff",
  },
  moreTagsText: {
    fontSize: 10,
    fontWeight: "700",
    color: GOLD,
    fontStyle: "italic",
  },
  cardActions: {
    flexDirection: "row",
    gap: 6,
  },
  actionBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  messagePlanBtn: {
    flex: 1,
    backgroundColor: GOLD,
    borderColor: GOLD,
  },
  messagePlanBtnText: {
    color: DARK_GREEN,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  skipBtn: {
    flex: 1,
    backgroundColor: "transparent",
    borderColor: "#dc2626",
  },
  skipBtnText: {
    color: "#dc2626",
    fontSize: 8,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
});
