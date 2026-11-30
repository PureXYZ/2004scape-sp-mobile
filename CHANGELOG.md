# Changelog

All notable changes to 2004Scape. Versions follow `VERSION` (major.minor.patch); each one is a GitHub release `v<version>`
with an Android APK and an iPhone IPA, with and without the bots' chat model.

## [1.3.0] - 2026-11-29

- **Much smoother on Android phones while you move.** Walking or turning the camera redraws the whole 3D world every
  frame, and on a mid-range phone that took about twice as long as a frame may: the game dropped to the 20s whenever you
  moved (GitHub issue #1). The drawing is now done by a WebAssembly module built from the game's own drawing code, which
  the phone runs two to three times as fast, with exactly the same picture. On a moto g (2025) with 500 bots: walking
  went from 28 to 50 frames a second at Lumbridge and at Varrock West bank, and in a thick crowd (30-40 players on
  screen) from 24 to about 43. iPhones get the same module: an iPhone 13 mini already held 50 frames a second, and draws
  a frame about 12 % faster. Where WebAssembly is switched off (Lockdown Mode) the game draws as before.
- **No more hitch every second or two while standing still.** The frames that refresh the whole picture took 40 ms
  on that phone; they take 23 now.
- **Frames no longer go missing on the way to the screen.** When the phone could not keep up, about one frame in
  five that the game drew was replaced by the next before it was shown. The game now waits for the screen's own
  frame, and nearly every frame it draws is seen.
- **The game keeps its 50 frames a second when a frame is nearly full.** The wait between two frames was at least
  4 ms whatever it asked for, so a frame that took 17 of its 20 ms made the game run at 46 a second.
- **FPS counter.** The frames a second the game draws show small and faint in the top left corner, beside the battery,
  so you can see how smoothly it runs on your phone (about 50 when all is well, 30 with Frame rate 30). It is on by
  default; Settings › Display › FPS counter hides it.
- **Tested on a real Android phone.** Until now the Android app had only run on the emulator. On a moto g (2025)
  (MediaTek Dimensity 6300, 4 GB, Android 16) everything works: starting up, logging in with the phone's keyboard,
  chat, the camera cutout on either side, saves in the Files app, vibration and sound.
- **Bot chat starts on Rules on Android phones with 4 GB of memory or less.** On such a phone the on-device chat model
  rarely had the 1 GB it needs beside the game, and when it did, a reply took 6 to 10 seconds instead of about one, so
  the bots mostly answered with their own lines anyway. You can still choose **On-device** in Settings › Bot chat, and a
  choice you already made is kept. iPhones and Android phones with more memory are unchanged.
- **A tip for slower phones.** If the game still stutters while you walk, set Settings › World › **Detail: Low** and tap
  **Restart to apply**: the world loses its ground decorations (rugs and the like) and some floor texture, and walking
  gets much smoother. On the moto g with 500 bots, before the WebAssembly drawing above, frames over 50 ms went from
  about 110 to 7 a minute while walking, and standing went from 43 to 49 fps. Standing still, the game holds 50 fps
  there at the default detail.
- **The Android tests run on a real phone** (for builders): `android/test/all.mjs --serial <phone>` passes on a phone
  as well as on the emulator (docs/ANDROID.md §9).

## [1.2.0] - 2026-11-03

- **XP drops.** Your total XP shows under the orbs, left of the minimap, and each gain rises into it with its skill's
  2004 icon, one row per skill (several skills in one tick make several rows). Tap the counter to open the Stats tab.
  Settings has a new **XP drops** category: On (the default) or Off, Speed Slow / Normal / Fast, and Style Separate (a
  row per skill) or Combined (one row with the skills' icons and the sum). Mobile layout only.
- **Fixed: walking somewhere you did not tap after turning the camera.** On the iPhone, a swipe on the world could be
  followed about 35 ms after the finger lifted by iOS's own compatibility click at the point where the swipe started,
  and your character walked there. Mouse button events within a second of a touch are now ignored. Taps are also
  stricter on both phones: only a short, still touch (under 250 ms, under 8 px) taps; a quick nudge turns the camera
  instead. A hold let go before its menu opens does nothing, the hold menu is now tap to pick (lifting the finger never
  picks an option), a slide on a side panel presses only an item you can drag or a scrollbar, and the press ring shows
  from 250 ms.
- **Bots do endgame content.** Veteran bots go on trips to 2004's high-level spots: blue, red and black dragons,
  hellhounds, fire giants, the Demonic Ruins' greater demons, and the King Black Dragon in teams they gather in chat
  and through friends' private messages. Rarely, a team of four with combat 100+ and the Prayer for it tries the
  Kalphite Queen, the 2004 way (Shantay pass, ropes, the burrow), and mostly fails. They sell their good drops at the
  trade banks, wear Mage Arena god capes, grab the wine of Zamorak at the Chaos Temple with Telekinetic Grab, shoot
  hill giants from safespots, and PKers camp the levers where the bossers come up. Weak bots keep away from monsters
  far above their level.
- **PKers loot.** A PKer that kills you picks up your items from the pile, as players did; other bots nearby come to
  pick over death piles (yours, and the drops of monsters killed near them).
- **Bots have lives.** A levelling bot has a goal that it keeps between sessions ("whats ur goal?" gets a real answer)
  and celebrates when it gets there. Bots get moods from what happens to them (tilted after deaths, bored, elated after
  a good drop) that change what they say, and sometimes what they do. Some rage-quit, hop worlds or log off after a big
  drop; now and then a bot has a whim for a while (something its role seldom does); a bot about to reach 99 gathers
  friends for it, and an elated bot may throw a small drop party of its own.
- **Word travels.** Rumours move bots (word of a drop party, a PK raid or a free mine spreads from bot to bot, and
  some go), bots remember each other across sessions (friends greet each other, grudges and kill-steal wars carry on,
  Edgeville has its rivals), slang and catchphrases spread between bots, and friends no longer all log in at once.
- **Late 2004 in the world.** The world is 23 November 2004: bots go to see Rellekka, fight its rock crabs and walk
  out to the new lighthouse, talk about the Fremennik Trials and Horror from the Deep, and about Castle Wars as coming.
  Some members keep kittens and cats (feeding them, buying a new one), play Runelink in Burthorpe's Games Room and
  Gnomeball at the Gnome Stronghold.
- **Bots walk like players.** Bots near you walk long ways in minimap-length clicks with short pauses, sometimes
  overshoot and come back, take different routes to the same place, and walk over to the bot they talk to and stop to
  type.
- **Bots' own talk (Settings › Bot chat).** With **Model**, the on-device chat model also words the bots' talk between
  themselves near you and their reactions to you (a gz on your level, a wave back, a word when you stand next to one,
  follow it or die near it). Rules, the default, keeps their scripted lines. It needs the on-device model (the full
  app) and a chat model other than Rules. On an iPhone 13 mini at Varrock West bank with 500 and 1000 bots for 30
  minutes the phone stayed at a nominal thermal state at 51 fps, with replies in about a second.
- **A new chat model.** The full apps carry a retrained chat model (release `model-v2`), trained on the bots' own
  talk and their reactions to you as well as their replies; its replies to you are as good as the first model's.
  Building from source fetches it with `prepare-model.sh --download`.
- **Bot chat fixes.** The chat model's check no longer turns down good replies about your fights or about following
  someone; the scripted replies answer the weather, "whats ur best skill", "hey <question>" and "where do you train,
  what level" better; a bot next to you says hello once while you stay near instead of again and again.
- **Bots get stuck less.** A bot no longer loses its click on a door that changed (the Kalphite Queen's altar, among
  others), the Watchtower's thief climbs back down, the walk to Yanille's bank is no longer taken for stuck, breaks no
  longer chain one after another, and fletchers no longer switch targets at once.

## [1.1.0] - 2026-10-27

- **The game uses less memory, so a crowded world with the bots' chat model is less likely to be cut short.** On an
  iPhone, the app now has WebKit tidy the game page's memory every 30 seconds while you play, and at once when the
  phone runs short or the chat model is about to load. With 1000 bots on an iPhone 13 mini that is about 35-60 MB less
  most of the time, and up to about 180 MB freed when it counts. And on both phones the music no longer renders a
  whole song the moment it starts: it stays about 20 s ahead of what is playing, which keeps 10-45 MB less in memory
  on average (up to about 160 MB less around a song change). The music sounds the same, except right after a quick
  song change: a new song now always starts clean, where before a few notes of the old one could carry over.
- **Fixed: the screen could flash black, or the game restart, while chatting with the bots.** With many bots online
  (1000 on an iPhone 13 mini) and the on-device chat model loaded, the phone ran short of memory: iOS ended WebKit's
  drawing process (the whole screen black for a moment) or the game's own (the game reloaded). The chat model let go
  on a memory warning but loaded again at the next line typed, 12 s later. Now, after a memory warning, the model
  rests for 10 minutes, and after that until the phone is no longer short of memory; it also stays unloaded while the
  phone already is. Meanwhile the bots use their scripted replies, and the chat says so: "Warning: low memory. The
  on-device chat model is off for 10+ minutes." and "Bots use scripted replies. Fewer bots (Settings > World) helps.",
  then "The on-device chat model is back on." when it is over. The same on Android. Claude online is not affected.
- **Music keeps playing.** A song now starts again when it ends, with no gap, for as long as you stay where it plays
  (or keep it picked in the music tab). Before, each song played once and then the music stopped until you walked
  into an area with another song. Level-up and other jingles still play once, then the area's song comes back. The
  music tab's Loop button is no longer needed.
- **Delete everything deletes more, and the log keeps no chat.** Settings › Saved data › Delete everything now also
  empties the app's log and forgets the recent `::` commands and typed amounts (the box says so). Your settings, the
  Claude key and remembered server passwords are kept, and the deleted saves still stay as `.bak` files until saved
  over. The log's line for each bot reply a model wrote no longer has what you said or what the bot said back: only
  which bot, how it was asked, and how it went.
- **Fixed: the minimap's zoom slider ran under other controls on some screens.** On a 1920×1080 Android phone at 420
  dpi the chatbox, lifted above the keyboard while typing, ran under the slider's magnifier and its + mark; it now stops
  short of them, wherever the magnifier is. Where the minimap is at its smallest (an iPhone or SE with Display Zoom,
  Android's Larger and Largest display sizes), the magnifier zoomed all the way in went half under the compass, and
  the + mark under it, next to the Run orb: the groove now ends a little lower there, clear of them. On the other
  iPhones and the iPads the slider is where it was; on the other Android screens it is too, or its end a pixel lower.
- **Fixed: the inventory could show only its stone background.** After a while the side panel sometimes came back
  empty, its tab still selected, and opening the tab again did not help (another tab and back did). The phone had
  dropped the panel's picture and the game only sent what changed. Now the panel, the chatbox, the minimap, the world,
  the title screen and the classic layout's pieces get their whole picture again within 2 seconds, and at once when
  the panel or the chatbox opens or the app comes back.
- **Minimap zooms out further.** The minimap's zoom slider now goes out to half the 2004 zoom (it stopped at three
  quarters), showing about 32 tiles around you; the 2004 zoom is now the middle of the groove. Past the edge of the area
  the game has loaded, the map is black.
- **Camera drag is slower.** Each Camera drag choice turns the camera more slowly: the new Normal is the old Slow, Slow
  is slower still, and Fast is the old Normal. A phone that was on Slow is on Normal now, at the same speed.
- **Battery.** The phone's battery level shows small and faint in the top left corner while you play (the status bar
  is hidden): red when low, green on the charger. It steps aside for windows and the keyboard, and the game's hover
  text moves just under it.
- **Online mode.** The app can play on a Lost City (Engine-TS 274) server that you or a friend run, on your Wi-Fi or
  on the internet, instead of the world on the phone: the title's new **World** button (and Settings › World › Play on)
  chooses This phone or a server, **Add server** takes an address and checks it, and switching restarts the game in
  that world (logging out first, or saving the phone's world first). Online you log in with a name and the server's
  password; a **Remember** box in the keyboard bar keeps it in the iPhone's Keychain (on Android encrypted with the
  Keystore) for **Continue as**, and **Accounts** lists the names played there. The touch interface is the same, Report
  abuse comes back to the chat bar, and the world settings, Bot chat and Saved data, which are the phone's world's, step
  aside. A server whose game data differs from the app's works too: what differs is downloaded and kept. A server
  that cannot be reached, or takes the connection and never answers, says so in a box, with Try again, Play offline
  and Choose world. On Android 17 the app asks for the local network permission before it connects to a server on your
  network; on the iPhone, when the local network is not allowed, the app says where to allow it. Lost City's
  official worlds are not supported. It saves the phone's memory (no world, no bots, no chat model on the phone), not
  much battery: drawing stays on the phone. How to run a server: [docs/ONLINE.md](docs/ONLINE.md). The world on the
  phone plays as before.
- **Bots always answer you.** A line said to a bot (by its name, in a private message, in a conversation with it or in
  its reply window) now always gets a reply, in every Bot chat mode: the chat model's words or the rules', or, when
  nothing understood it or the model failed, the bot's own shrug or nod ("sry what?", "idk tbh", "wat", "oh ok"). A
  line that asks for no answer ("ok", "ty", a smiley) is answered as often as before. A question to no one in
  particular gets an answer more often, a bot on a short break answers when it is back (sometimes "sry was afk"
  first), and with two conversations going only the bot you spoke to last replies.
- **Fixed: coming back from a death poisoned.** A poisonous monster's hit in the tick before you died could poison you
  again at Lumbridge (a bug in Lost City's content). Death now clears it, and so does the end of a duel. This fix is in
  the bots' content, so it applies with the bots on; with Bots Off the game runs Lost City's scripts unchanged.
- **No more free rune arrows in the Wilderness.** A bot's arrows in a fight with a player are used up instead of
  dropping under its target, so Edgeville's Wilderness no longer fills with arrows that no bot picks up; your own arrows
  drop as before. Ranged and magic bots training on monsters pick up their arrows and their kills' worthwhile drops,
  and a bot vendor's falling price now stops above what High Alchemy pays for the item.
- **Bots find their way better.** At the Agility Arena a bot plans a route across the platforms to the flashing pillar
  instead of trying the nearest obstacle, so it tags pillars again. A bot beside a rock, a tree or water no longer
  walks 50 tiles off when its destination is inside it, bots no longer walk in circles over White Wolf Mountain, and
  bots on Rune Mysteries walk to the Wizards' Tower's door instead of ending up in the swamp.

Performance work that changes nothing a player can see or hear: the same game state and bot behaviour, the same pixels
and sound samples, 600 ms ticks, and saves that are byte for byte the same. Each change was checked against the code it
replaces, and main and this build were run side by side from the same seeds at 0, 500 and 1,000 bots. The numbers below
are from a Mac (M2), in WebKit as the iPhone runs it and in Chrome as Android's WebView does, except the audio line's
and the chat model's, from an iPhone 13 mini, and Android's frame stalls, from the Android emulator. On that iPhone,
measured before the last change below (Less drawing standing still), the whole phone used about 20 % less CPU standing
in the world or at the title (11 % walking), the title was up 0.8 s sooner, and the game held 50 to 80 MB less memory
while playing; on the iPhone that last change gives some of the CPU time and memory back (its bullet has the numbers).
The only new text is in Settings › About's licences: libbzip2
is now used by the client and the World map too.

- **Faster start.** The client unpacks its archives with the engine's libbzip2 instead of its JavaScript decoder, the
  engine starts while the page builds its controls, and song lengths and animation timings come from a table made at
  build time instead of being worked out at every start. The title is up in about 0.56 s instead of 1.25 s (WebKit;
  Chrome 0.67 s instead of 1.42 s), and the page's peak memory while starting is about 160 MB lower.
- **Lighter drawing.** Each canvas gets only the pixels that changed since its last frame, and none when nothing moved:
  WebKit's GPU process works about 55 % less at the title and about 75 % less standing in the world, at the same frame
  rate. On Android a canvas gets its whole frame when any of its pixels changed, and none when nothing moved (only the
  changed part made the frames stall there): on the emulator a frame of 100 ms or more comes a third to three quarters
  as often as before (about half as often walking, alone or with 500 bots), at 1.5 to 3 more frames a second. The 3D
  renderer makes no garbage per frame. On Android the HUD updates right after each game frame instead of on every
  display frame.
- **Less drawing standing still.** While the camera does not move, the 3D world is drawn again only where something in
  it changed (a player or NPC moving or animating, a fire, the fountain's water), with the same pixels as when it is
  drawn whole. Walking and turning the camera draw whole frames, as before. On the Mac, standing at Varrock West with
  500 bots, WebKit's web process (the page and the engine) works about 23 % less and the page's main thread in Chrome
  about 38 % less; at Lumbridge without bots 19 % and 29 % less. On the iPhone 13 mini the work standing still about
  halves (the whole phone's CPU cycles −43 % at Lumbridge, −35 % at Varrock West with 500 bots), but iOS then runs the
  rest at lower clocks and partly on its efficiency cores, so the time does not drop: standing at Lumbridge the whole
  phone is busy about 4 points of a core more (92 → 96 %) and WebKit's GPU process about 32 % more, while fishing the
  whole phone is busy about 6 points less. The game holds about 34 MB more memory at Lumbridge (up to 65 MB more at
  Varrock West with 500 bots). Every 64 frames (about 1.3 s) one whole frame is drawn as a safety net, a little slower
  than the rest (frame time p99 21 → 27 ms; still no frame over 33 ms standing at Lumbridge). Whether it saves battery
  was not measured. On the Android emulator standing still runs at more frames a second (43 → 49 at Lumbridge, 38 → 45
  at Varrock West with 500 bots), but a frame of 100 ms or more comes about three times as often, which undoes the
  Lighter drawing gain above for standing still; walking is about the same. Every frame of the test play-throughs was
  checked against a full drawing of it, and a new test suite (`web/test/render-verify`) plays 35 scenarios for it
  (people and NPCs coming and going, 500 bots, doors, fires, water, fights, menus, every panel, other screen sizes, low
  detail) and compares each frame with a full drawing of it, pixel by pixel and in what the frame leaves behind (the
  options menu, where a tap walks, the water's animation): over 1.3 million frames drawn in part, in WebKit, in Chrome,
  as the Android app's page and in the app on an iPhone, and none differed.
- **Less memory.** Collision zones with nothing in them share one array, the scripts' bytecode is kept in typed arrays,
  and the music lets go of the sound it has played: the engine's heap after start is about 39 MB smaller in
  JavaScriptCore. The 30 MB of files the engine reads only to start are freed as soon as the world has started instead
  of at the engine's next full garbage collection, up to a minute or so later. The World map no longer loads four grids
  that only the 2004 applet's keys draw, keys the phone's map does not have: 9 MB less from its first opening on.
- **Audio at rest.** With Settings › Sound on Mute, the game's audio stops after 10 s with nothing playing and starts
  again with the next sound: on an iPhone 13 mini a silent stretch costs about 23 points of a core less, and a sound with
  no touch before it comes out about 7 ms later (about 40 ms after minutes of silence). Play, the default, is as before.
- **The chat model when you chat.** With the bots and the on-device chat model, the model now loads when you start
  typing (or open a private message), not each time you enter the world, and a Jmod's `::` command does not load it:
  an iPhone 13 mini keeps about 100 MB less for the 5 minutes after entering the world in a session without chat.
  Measured on that phone, no bot's reply came later (43 trials). The first load after an install or an update, the slow
  one, still starts on entering the world.
- **A cheaper world tick.** The engine's loops run without generators and skip work whose result is already there; the
  bots' route and zone searches, player lists, word filter and walking graph do the same work with less. A tick with 500
  bots takes about 21 % less time in JavaScriptCore (about 26 % in V8), with 1,000 bots about 18 % (32 %).

## [1.0.0] - 2026-10-20

The first public release: Lost City (RuneScape revision 274, as of 2004) as a single-player game that runs entirely on
the phone, on iPhone and Android. It is a derived work of Lost City (Engine-TS, Client-TS, Content) and of
2004sp-progressive's bot AI, and most of its own code was generated with Claude (Anthropic) through Claude Code.

- **The whole game, offline.** The Engine-TS game server runs inside the app next to the Client-TS web client: no
  server, no account, no network. Type any name to make a character (no password), and **Continue as <name>** brings
  it back with one tap. Saves stay on the phone and can be copied out with the Files app.
- **A mobile interface in the 2004 look.** Full-screen landscape world with the round minimap, orbs, the 13 classic tabs
  on stone slabs and sliding panels; taps, hold for the options menu, drag to turn the camera, pinch to zoom; a native
  keyboard bridge with chips for amounts and commands; tap-to-drop; the action label beside your finger. The original
  765×503 **Classic** layout is one setting away.
- **Bots.** Up to 1,000 other players (500 by default) run by the AI of 2004sp-progressive: they train, bank, sell at
  Varrock West, fight, PK in the Wilderness, come and go in sessions, add you as a friend and answer when you talk to
  them. Their world and progress are saved between launches.
- **Bot chat.** Bots answer in their own words with a small on-device language model (Qwen3.5 0.8B trained on
  2004-style chat; offline, in the full builds), with the built-in rules, or with Claude online using your own API key.
- **World settings.** Members, XP rate (1× to 50×), Jmod (developer commands on or off) and bots online, applied by
  a restart. Also **Tap options** for Attack and **Saved data** (delete a character, reset the world), which apply at once.
- **World map.** The 2004 world map with its key, overview and underground views.
- **About.** Settings › About shows the version and build, the disclaimer, the credits and the licences of everything
  the app is made from (LICENSE, THIRD_PARTY_NOTICES.md).
- **Builds.** Android 11+ (arm64) APKs signed with the 2004Scape key; unsigned iPhone IPAs (iOS 18.4+) for SideStore,
  AltStore or Sideloadly; each in a full (with the chat model) and a lite (without) variant.
