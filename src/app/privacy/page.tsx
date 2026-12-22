import { EarlyAccessNotice, LegalPage } from "@/components/features/LegalPage";
import { CONTROLLER } from "@/lib/constants/legal";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Privacy policy · LogEveryLift" };

// Written from docs/privacy/data-inventory.md. Change both together.
export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy">
      <EarlyAccessNotice />

      <h2>Who is responsible</h2>
      <p>
        LogEveryLift is run by {CONTROLLER.name}, a private individual in {CONTROLLER.location}, who is the data
        controller for the personal data described here. Contact:{" "}
        <a href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</a>. There is no company behind the app and no data
        protection officer.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Account:</strong> your name, email address and password. The password is stored only as a salted
          scrypt hash.
        </li>
        <li>
          <strong>Notifications, if you turn them on:</strong> your device&apos;s push address and the keys that encrypt
          notifications for it, the alerts of a bike ride or run in progress until they are sent, your on or off
          switch for each kind of notification, and the days the evening check-in was sent (kept 30 days).
        </li>
        <li>
          <strong>Profile, if you fill it in:</strong> gender, year of birth, height, body weight, training goals and
          experience level, and your body weight history. Body measurements you log (neck, shoulders, chest, waist,
          hips, arms, legs and their lengths, in cm, with a date) and their history. Body ratios and the body fat
          estimate are calculated from them when you look and are not stored.
        </li>
        <li>
          <strong>Training:</strong> workouts, sets, reps, weights, durations, distances, heart rate zones, effort
          ratings (RIR/RPE), missed sets, how you felt and your readiness score, personal records, programs, training
          cycles and their dated sessions (each day&apos;s planned sessions, and any you move, skip or add, with an optional
          reason you write), seasons (a long goal in your own words, its dates and the goal after it) and the races in them (name,
          date, kind, distance and priority), and any notes you write. Each change to a program, cycle, dated session or season is kept
          as a version you can restore, with who made it (you, an assistant you connected, or the app) and the reason given.
        </li>
        <li>
          <strong>Structured sessions and planned versus done, if endurance features are on:</strong> the steps of
          your swim, bike and run programs (repeats, targets as a share of your thresholds, ramps, cadence, stroke and
          equipment), and for each dated session its priority, whether it is part of a brick, whether you did it or
          missed it, an optional reason for a miss, in your own words or picked from a list (such as sick, no time,
          travel or another sport) with an optional note. For another sport you can pick the Garmin activity you did instead,
          and its sport and minutes are copied into the reason, and the Garmin activity you or your assistant
          picked for it. A session you change for one day only gets its own copy of the program. From this the app works
          out how much of each session you did and how many weeks you followed your plan. Each change is kept as a
          version you can restore. After a session, the result of each step is kept with your logged sets (its status,
          time, distance, extra time, an average you type in, effort, a note, and a copy of the step as planned with the
          thresholds used), from the guided player or typed in by you or your assistant. For a bike ride the app also keeps
          whether you rode indoors or outdoors, whether you ended before the last step, and per step your average power,
          maximum heart rate, average cadence, average speed, climbing, any change you made to the target, and where each
          number came from. For a run in run mode it keeps whether you ran on a treadmill or outdoors, an outdoor
          run&apos;s surface, the reason you pick if you end it early (tired, pain, time or other), for the run of a brick
          the ride it follows, and per treadmill step the distance, average speed and incline worked out from the belt
          speed and incline you set. In ride mode and run mode it keeps the plan as it was at the start and each tap you
          make (start, pause, skip, an extra minute, a target change, belt speed or incline, lap, end) with its time. If Garmin is on for your account, a Garmin
          bike ride that overlaps your ride (or a Garmin run that overlaps your run, also as part of a multisport activity)
          fills the step numbers you left empty, and the app keeps what was there before so Undo can restore it, and
          whether you undid it. From your logged sessions and thresholds
          the app also works out a training load and your fitness, fatigue and form; these are calculated when shown,
          not stored.
        </li>
        <li>
          <strong>Sick periods, if endurance features are on:</strong> the days you were sick, how bad it was (mild,
          moderate or severe) and your notes. Sessions on those days count as missed because of illness, and the app
          gives the rule for a safe return to training. It never changes your plan by itself. Only you and your own connected assistant read them; they are never sent to AI Setup.
          Each change is kept as a version you can restore.
        </li>
        <li>
          <strong>Fueling and race plans, if endurance features are on:</strong> what you took in during a session
          (carbohydrate, fluid, sodium, caffeine and the products you used), a score for gut symptoms after it and
          your notes; your own fuel products; sweat-rate tests (your weight before and after, what you drank and
          passed, the temperature, and a sweat sodium value if you have one); and the inputs of a race-day plan
          (start time, expected leg and transition times, fuel interval). Targets, pacing and the fuel schedule are
          calculated when shown, not stored. Only you and your own connected assistant read them; they are never
          sent to AI Setup. Each change to a race plan is kept as a version you can restore.
        </li>
        <li>
          <strong>Coach memory:</strong> short notes that you or an AI assistant you connected keep about your
          training (preferences, limits in your life, observations and decisions), so the assistant knows your
          context next time. You see and edit them in More → AI coach → Memory. Only you and your own connected
          assistant read them, and for admin accounts the adaptive coach and the coach chat.
        </li>
        <li>
          <strong>Adaptive coach checks, admin accounts only:</strong> after a workout, after a ride or run done on
          the watch alone once Garmin has it, at 23:00 on a day with a
          missed session, and when you later answer that you did another sport that day, the app asks Anthropic&apos;s Claude for proposed changes to the plan. It keeps the proposal
          (a summary and the changes with their reasons), what you did with it, the cost of the check, and which
          off-plan patterns it found and which it told you, so each one is told once. Nothing in
          your plan changes until you accept. Closed checks are deleted after 180 days.
        </li>
        <li>
          <strong>Coach chat, admin accounts only:</strong> a chat with the coach inside the app. It keeps your
          messages, the coach&apos;s answers, the changes it proposed and what you did with them, and the cost of each
          answer. Nothing in your plan changes until you tap Apply. Conversations are deleted after 90 days.
        </li>
        <li>
          <strong>Thresholds:</strong> values you enter or get from a field test, such as your FTP, threshold heart
          rate, maximum heart rate, threshold run pace, swim pace and the cadence you usually ride and run at, each with
          its date, so you keep a history. An AI assistant you connected can propose a value with a short reason and
          the data it used (dates, Garmin activities and numbers). It becomes a threshold only when you tap Accept in
          Account → Training numbers. We keep each proposal, and whether you accepted or declined it, until you delete
          your account. For admin accounts, the coach chat can propose an FTP or threshold heart rate on a card with the
          rides or tests behind it; it becomes a threshold only when you tap Apply, and you can undo it in Changes.
        </li>
        <li>
          <strong>Athlete profile, if endurance features are on:</strong> the days and hours you can train, your
          endurance experience, your strength goal, and injuries or physical limits you enter (where, what happens,
          what to avoid, and whether it still hurts). Each change is kept as a version you can restore.
        </li>
        <li>
          <strong>Settings:</strong> your time zone (taken from your browser the first time you open the app, so
          that &quot;today&quot; is your own day), the units you want distances shown in, whether missed-workout
          reminders are on, whether endurance features are turned on for your account, and which parts of the home
          screen you show, in which order and size.
        </li>
        <li>
          <strong>AI Setup:</strong> the plans you build, the change you ask for and your answers to check-ins.
        </li>
        <li>
          <strong>Social:</strong> friends, friend requests, nudges, reactions, programs you share and invite links
          you create.
        </li>
        <li>
          <strong>Primary gym</strong>, if you pick one: which gym, taken from OpenStreetMap.
        </li>
        <li>
          <strong>Feedback</strong> you send from the app.
        </li>
        <li>
          <strong>Technical:</strong> for each signed-in device, the IP address and browser user agent, kept with
          the login session. IP addresses also appear in the server log when login or sign-up is rate limited.
        </li>
        <li>
          <strong>Connected AI assistants:</strong> if you connect an assistant such as Claude or ChatGPT through the
          app&apos;s MCP server, the connection, the access you chose for it, and its access tokens.
        </li>
      </ul>
      <p>
        Body weight, body measurements, heart rate, readiness, how you felt, thresholds, injuries, sick periods, gut symptoms, sweat tests and free-text notes, coach memory and reasons for a missed session included, can reveal things about your health.
        We treat all of it as health data under GDPR Article 9 and process it only with your explicit consent, which
        you give when you create your account.
      </p>

      <h2>Why, and on what legal basis</h2>
      <ul>
        <li>
          <strong>Running the app for you</strong> (account, training log, programs, progression suggestions,
          friends): the agreement between us, GDPR Article 6(1)(b), and for health data your explicit consent,
          Article 9(2)(a).
        </li>
        <li>
          <strong>Security</strong> (sessions, rate limiting, stopping abuse): legitimate interest in keeping the
          service and your account safe, Article 6(1)(f).
        </li>
        <li>
          <strong>AI editing in the plan builder:</strong> for the app&apos;s admins only, a separate consent they are
          asked for before the first use, Article 6(1)(a) and 9(2)(a). For everyone else, a change you ask for comes
          from changes already saved in the app, and your request is not sent to anyone.
        </li>
        <li>
          <strong>Feedback:</strong> legitimate interest in improving the app, Article 6(1)(f).
        </li>
      </ul>
      <p>
        There is no advertising, no analytics, no tracking and no selling or sharing of data for marketing. Your data
        is not used to train AI models by us.
      </p>
      <p>
        Progression suggestions (the weight or reps to try next) are calculated automatically from your logged sets.
        They are training suggestions only and have no legal or similarly significant effect on you.
      </p>

      <h2>Where the data is and who else sees it</h2>
      <p>
        The app and its database run on hardware the controller owns, in Norway. Only the controller has access to
        it. The following services also receive data:
      </p>
      <ul>
        <li>
          <strong>Cloudflare</strong> (USA) sits in front of the site for TLS and protection against attacks. All
          traffic, including your IP address, passes through it. Transfers to the USA rely on the EU-US Data Privacy
          Framework and Cloudflare&apos;s standard contractual clauses.
        </li>
        <li>
          <strong>OpenFreeMap and OpenStreetMap</strong>, for the gym map. When you open the map, your browser loads
          the map from OpenFreeMap (Hungary), which sees your IP address. It says it keeps no IP addresses in its
          access logs, only in error logs for up to 7 days, and may use Cloudflare to deliver the map. Gym
          searches go through our server, so the OpenStreetMap search services see the name you searched for
          (Nominatim, run by the OpenStreetMap Foundation, UK) or, for &quot;Gyms near me&quot;, your position rounded
          to about a kilometre (Overpass, run by FOSSGIS e.V., Germany), but not your IP address or who you are. In
          Norway, &quot;Gyms near me&quot; uses our own copy of OpenStreetMap&apos;s gyms, so your position is not sent
          at all. Our server receives your exact position for that search and does not store it.
        </li>
        <li>
          <strong>Brønnøysundregistrene and Kartverket</strong> (Norway), to find gyms OpenStreetMap doesn&apos;t
          have. A gym search by name also goes, from our server, to the business register run by
          Brønnøysundregistrene, which sees the words you searched for but not your IP address or who you are.
          Kartverket&apos;s address service is then asked where the gyms it found are. It only receives those
          gyms&apos; business addresses, nothing about you.
        </li>
        <li>
          <strong>Your device&apos;s push service</strong> (Apple, Google, Mozilla or Microsoft, in the USA), only if you
          turn on notifications. During a ride or run our server sends each alert, such as the next step&apos;s
          target and time, to the push service your browser uses, which passes it to your device. The text is
          encrypted for your device. The push service sees your device&apos;s push address, when each alert is sent and
          its size, how long it may wait (60 seconds) and that it is urgent, and the operator&apos;s contact address.
          It does not see which ride or run the alert is about.
          For the app&apos;s admins, a device with alerts on also gets a push when the adaptive coach has a
          proposal with changes. It holds only the number of changes, never what the coach wrote. With the evening
          check-in on, you get at most one push a day at 20:00 when a workout planned for today is not logged. It
          names the workout, never a reason or a health detail. When a friend reacts to your workout, nudges you or
          sends you a friend request, you get a push too. A reaction names the friend, the emoji and the workout, a
          nudge names the friend, and a request names nobody. A kind of notification you switch off in Settings is
          not sent.
        </li>
        <li>
          <strong>Anthropic (USA)</strong>, only for the app&apos;s admins. Today the only admin is the operator, so
          only the operator&apos;s own training data is sent, and no other user&apos;s. For each adaptive coach check
          our server sends the athlete profile, current injuries, coach memory, the active cycle and its race, today&apos;s
          Garmin readiness, and the planned sessions of the last 14 days and the next 7 with what was done and why a
          session was missed. After a ride or run it also sends the step check of that session (your average power,
          heart rate, cadence, pace and time on the work steps against the plan) and, when your last rides or runs
          went off plan the same way, those averages with your heart rate zone and the threshold they are judged
          against (FTP, threshold heart rate, max heart rate or threshold run pace). For each message in the coach chat it sends what you wrote in that conversation and
          what the coach reads to answer: your planned sessions with what was done, your weekly compliance, the active
          cycle, your recent Garmin activities (sport, date, name, time, distance, load, heart rate and cadence), coach
          memory, the athlete profile and current injuries.
          The coach can also read your current thresholds with their date, a program with its sets and its steps
          in watts, heart rate or pace, how a done ride or run went against its targets, one Garmin activity with
          its laps, heart rate and power, your training load and form, today&apos;s Garmin readiness with the sleep,
          HRV, resting heart rate and body battery behind it, and the sets you logged for one exercise (reps,
          weight, RIR and RPE). When it proposes a workout for one day, it also gets that workout&apos;s steps in
          watts, heart rate or pace, the thresholds it used, and for a ride your average power and heart rate on up to
          three recent steady indoor rides. When it proposes an FTP or threshold heart rate, it also gets the date,
          time, power and heart rate of the rides, runs or tests it named, and your current value with its source and
          date. When it proposes a change to a strength exercise, it also gets the change, the weight the
          app&apos;s progression would set next, your last three sessions of that exercise (reps, weight and RIR),
          your current injuries, the days since you last did it, and the dates of the coming sessions of that
          program. When it proposes a change to a program, such as a new exercise or a new set list, it also gets
          the exercises and their sets before and after the change, and the dates of the coming sessions of that
          program. No notes go with them.
          Your name, email, birth year, body weight, body
          measurements, workout notes, fueling and sick-period notes are not sent.
        </li>
        <li>
          <strong>Google Drive</strong> stores an off-site copy of the backups. The backups are encrypted before they
          leave the server, and Google does not have the key.
        </li>
        <li>
          <strong>OpenRouter and the AI model providers it routes to</strong>, only for the app&apos;s admins, and only if
          they opt in to AI editing. A change no one asked for before goes to a model, and the answer is saved
          without any user id for everyone to reuse. Other users&apos; requests are never sent. What
          is sent: an age band (not your birth year), gender, goals, experience level, what you picked (training
          days, equipment, session length, muscles to prioritise and joints to spare), the names of the exercises
          available to you including custom ones, the draft plan, and up to 200 characters of the change you typed.
          Your name, email, body weight, weights lifted and training history are not sent. The app uses free models, and providers of free models may
          store requests and use them to train their models. They can be outside the EEA, including the USA. You
          consent to this transfer when you opt in (GDPR Article 49(1)(a)), and you can stop using AI editing at any
          time.
        </li>
      </ul>
      <p>
        <strong>Other users</strong> can find you by your name, or by your full email address if they already know
        it. Your email is never shown to them. Friends see your name and avatar, reactions and nudges between you, and
        programs you share with them. Unless you turn off &quot;Show workout activity to friends&quot; in Account,
        they also see your completed workouts: the program, date, duration, how you felt, each exercise with its sets
        (weight, reps, time, distance), your personal records, streak and weekly volume. Your notes, effort ratings,
        heart rate zones, readiness, thresholds, athlete profile, injuries, sick periods, missed sessions, step results,
        body measurements, fuel logs, sweat tests, race plans,
        training load and how well you follow your plan are never shown to them. A planned session you mark as done shows to them as any other completed
        workout.
      </p>
      <p>
        <strong>Gym map:</strong> if you pick a primary gym, everyone on LogEveryLift can see your name and avatar
        listed under that gym on the map, and send you a friend request. Only the gym is shown, never when you train.
        You can remove it in Account at any time.
      </p>
      <p>
        <strong>Invite links:</strong> the link you share from the app carries a code tied to your account. Someone
        who creates an account through it sends you a friend request, which you can accept or decline. The code only
        works for new accounts, and the page it opens does not show your name.
      </p>
      <p>
        <strong>Support and debugging:</strong> the controller can view the app as a given user to investigate a
        problem. This is used only when needed to fix something, and such a session is marked as one in the
        database.
      </p>
      <p>
        <strong>AI assistants you connect yourself</strong> (MCP) get the access you choose when you connect them:
        read only, or read and change. They can read your profile, body weight, time zone, display units, how your home screen is arranged, whether endurance features are
        on, programs (with their structured steps), cycles and their dated sessions with planned versus done, step results, your bike rides from ride mode and runs from run mode, and training load, seasons and their races, coach memory, thresholds, the athlete profile with injuries and sick periods, fuel logs, fuel products, sweat tests and race plans, and workout history: sets, weights, heart rate zones, effort, how you felt, your readiness and the
        notes you write on workouts, sets and exercises. If Garmin is on for your account, they can also read data from it. With read and change
        access they can also change your profile, body weight, time zone, display units, programs and their steps, cycles, dated sessions, seasons and races, see and restore earlier
        versions of your programs, cycles and seasons, write coach memory, thresholds, the athlete profile, injuries and sick periods, propose a threshold for you to accept or decline, log fuel, sweat tests and fuel products, change race plans, create custom exercises, log a workout you did and its step results, mark a planned day
        or session as done, and mark a planned session as missed. History shows such a workout as logged by your assistant. That provider&apos;s own privacy
        policy applies to what it does with the data. You can disconnect an assistant at any time in More → AI
        coach → Connection, and it loses access at once.
      </p>
      <p>The &quot;Copy prompt&quot; button on More → AI coach → Your own AI chat only copies text to your clipboard; nothing is sent from our server.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Your account and everything in it: until you delete your account.</li>
        <li>
          Deleting your account removes it from the live database at once. Encrypted backups are rotated out within
          90 days.
        </li>
        <li>
          Earlier versions of your programs, cycles and seasons: one year, but the newest version of each is always kept.
          Programs, cycles and seasons you delete can be restored for 90 days, then they are deleted for good.
        </li>
        <li>Adaptive coach checks (admins only): 180 days after the check, or until it is closed if later.</li>
        <li>Coach chat conversations (admins only): 90 days after each message.</li>
        <li>
          Coach memory: until you delete an entry. A deleted entry can be restored for 90 days, then it is deleted
          for good.
        </li>
        <li>
          Thresholds, the athlete profile and injuries: until you delete them or your account. A deleted threshold
          or injury can be restored for 90 days, then it is deleted for good.
        </li>
        <li>
          Sick periods: until you delete them or your account. A deleted sick period can be restored for 90 days, then
          it is deleted for good. A one-day copy of a program goes when its session goes back to the plan or is removed.
        </li>
        <li>
          Body measurements: until you delete them or your account.
        </li>
        <li>
          Fuel logs, fuel products, sweat tests and race plans: until you delete them or your account. Fuel logs on
          Garmin sessions also go when you delete your Garmin data. The sport and minutes of a Garmin activity copied into
          a missed reason stay until you change that answer or delete your account.
        </li>
        <li>
          Step alerts: each alert is deleted when it is sent. A device you turned them on for is kept until you sign out
          on it, its push service says it has gone, or you delete your account.
        </li>
        <li>Login sessions, with IP address and user agent: 30 days after last use.</li>
        <li>Server logs: 7 days.</li>
        <li>Request traces (how long each request and database query took, without their contents): 24 hours.</li>
      </ul>

      <h2>On your device</h2>
      <p>
        The app sets one login cookie and one short-lived cache of it, both needed to keep you signed in. It also keeps
        your active workout, rest timers, a guided session in progress until its results are saved, unsynced changes, the time of the newest friend activity it told you about and display settings in your browser&apos;s local storage,
        and keeps a copy of the app&apos;s own code (scripts, styles and fonts) so it opens fast. That copy holds no
        personal data. Pages and your data are never stored in it. If you turn on step alerts, your browser also keeps a push
        subscription and a small service worker that shows the alerts. All of this is needed for the app to work, so we don&apos;t ask
        for cookie consent. Signing out clears it, apart from your display settings. There are no third-party cookies.
      </p>

      <h2>Your rights</h2>
      <ul>
        <li>
          <strong>See and take your data</strong> (access, portability): Account → Download My Data gives you
          everything as a JSON file.
        </li>
        <li>
          <strong>Correct it:</strong> edit your profile, workouts and sets in the app.
        </li>
        <li>
          <strong>Delete it:</strong> Account → Delete Account, or delete single body weight entries, body measurements and workouts.
        </li>
        <li>
          <strong>Withdraw consent:</strong> for AI editing, turn it off in Account; for health data, delete your
          account. Withdrawing doesn&apos;t affect what was done before.
        </li>
        <li>
          <strong>Object to or restrict processing</strong>, or ask anything about your data: email{" "}
          <a href={`mailto:${CONTROLLER.email}`}>{CONTROLLER.email}</a>. You&apos;ll get an answer within one month.
        </li>
        <li>
          <strong>Complain</strong> to the Norwegian Data Protection Authority,{" "}
          <a href="https://www.datatilsynet.no">Datatilsynet</a>, or the authority where you live.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Traffic is encrypted with TLS, passwords are hashed, every request is checked against your account, and
        backups are encrypted. This is a hobby project, so security is a reasonable best effort without audits or
        certifications. If a breach puts your data at risk, we will tell you and Datatilsynet as the law requires.
      </p>

      <h2>Age</h2>
      <p>You must be at least 13 to use LogEveryLift.</p>

      <h2>Changes</h2>
      <p>
        When this policy changes in a way that matters, the date at the top changes and the app tells you on the home
        screen. When a change needs your consent again, such as a new kind of health data or a new purpose, the app
        asks you to accept the new version. See also the <Link href="/terms">terms of use</Link>.
      </p>
    </LegalPage>
  );
}
