# Poller n01 — wdrożenie

Serwerowy poller zastępuje przeglądarkę admina: pobiera wynik z n01,
zapisuje `liveScore/data` do Firebase i po zakończeniu meczu wpisuje
protokół do `upcomingMatches` (do zatwierdzenia przez admina w
„Oczekujących Protokołach Meczowych”).

**Co się zmienia dla Ciebie:** nie musisz już trzymać otwartej karty
ani drugiego urządzenia w trakcie meczu. Wystarczy, że klikniesz
„Start transmisji” jak dotąd — resztą zajmuje się GitHub Actions.
Protokoły dopisują się też za mecze rozegrane **bez włączonego live**.

Pliki: `scripts/n01-poller.mjs` (poller), `scripts/n01-poller.test.mjs`
(testy na mocku), `scripts/set-admin-claim.mjs` (jednorazowe nadanie
roli botowi), `.github/workflows/n01-poller.yml` (cron co 5 minut).

---

## Krok 1. Utwórz użytkownika-bota w Firebase Authentication

**Alternatywa (prostsza): zarejestruj bota na stronie.** Tak, możesz
zamiast dodawać użytkownika w konsoli po prostu zarejestrować się
e-mailem bota na stronie — to tworzy dokładnie tego samego użytkownika
w Firebase Authentication, a do tego od razu profil w bazie
(`users/{uid}`) i wysyła e-mail weryfikacyjny. W formularzu wpisz
imię i nazwisko bota, np. `Poller` / `n01` — **nie** imię i nazwisko
prawdziwego gracza, żeby bot nie mylił się z zawodnikiem. Bot dostanie
też 25 Dart Kasa za rejestrację i `signedUpForSeason1: false`, więc
nie pojawi się na liście zatwierdzonych graczy sezonu. Po rejestracji
kliknij link weryfikacyjny w skrzynce bota, wyloguj się z konta bota
i zaloguj z powrotem na swoje konto admina. UID bota skopiujesz potem
z konsoli Firebase. **Uwaga: rejestracja NIE nadaje roli admina** —
krok 2 (claim) nadal jest konieczny.

Ręcznie w konsoli (jeśli wolisz):

1. Otwórz konsolę, którą podałeś:
   `https://console.firebase.google.com/project/akademicka-liga-darta/authentication/users`
2. **Add user** (Dodaj użytkownika): wpisz adres e-mail bota
   (np. dedykowany adres, inny niż Twój) i silne, losowe hasło.
   Zapisz hasło — będzie potrzebne tylko raz, jako sekret GitHub.
3. Skopiuj **UID** nowego użytkownika (kolumna „User UID” po kliknięciu
   użytkownika).
4. Zalecane: zweryfikuj e-mail bota, klikając link z maila.
   **Uwaga: w konsoli Firebase NIE ma przycisku ponownego wysłania
   maila weryfikacyjnego** — ponowne wysłanie robi się tylko z aplikacji
   (na stronie jest już przycisk „Wyślij link weryfikacyjny ponownie”
   w oknie logowania, po pushu). Jeśli link wygasł, najprościej usuń
   konto bota w konsoli i zarejestruj go jeszcze raz na stronie —
   rejestracja wysyła świeży link automatycznie. Poller loguje się
   przez REST, więc weryfikacja nie jest ściśle wymagana przez sam
   skrypt — ale jeśli reguły bazy sprawdzają `email_verified`,
   niezweryfikowany bot dostanie odmowę zapisu.

## Krok 2. Nadaj botowi rolę admina (custom claim — WAŻNE)

Uwaga, to najczęstsza pułapka: **admin to NIE jest pole w bazie**
`users/{uid}`. Na stronie jedynym źródłem prawdy jest custom claim
`"admin"` w tokenie Firebase Auth:

```js
currentUserIsAdmin = idTokenResult.claims.admin === true; // index.html
```

Claimu nie da się ustawić z konsoli Firebase — tylko przez Admin SDK.
Użyj dołączonego pomocnika (raz, lokalnie):

1. Firebase Console → **Ustawienia projektu → Konta usługi**
   → **„Wygeneruj nowy klucz prywatny”**. Zapisz JSON, np. jako
   `/tmp/sa.json` na swoim komputerze.
2. W katalogu repo:
   ```bash
   npm install --no-save firebase-admin
   FIREBASE_SERVICE_ACCOUNT_PATH=/tmp/sa.json node scripts/set-admin-claim.mjs --uid <UID_BOTA>
   ```
3. Sprawdź:
   ```bash
   FIREBASE_SERVICE_ACCOUNT_PATH=/tmp/sa.json node scripts/set-admin-claim.mjs --check --uid <UID_BOTA>
   ```
   Powinno pokazać `customClaims: {"admin":true}` i `admin: TAK`.
   Sprawdza też `emailVerified` — jeśli link weryfikacyjny ciągle
   wygasa (np. skaner poczty klika w link przed Tobą), dodaj flagę
   `--verify-email` do polecenia z punktu 2 — oznaczy e-mail bota jako
   zweryfikowany bez linku, przez Admin SDK. To konto bota, którego
   jesteś właścicielem, więc to legalny sposób, a nie obejście dla
   prawdziwych graczy.
4. **Usuń klucz serwisowy z dysku** (`rm /tmp/sa.json`) i, jeśli
   `firebase-admin` nie jest Ci już potrzebny, usuń `node_modules`.
   Klucza serwisowego nie wolno commitować ani wysyłać nikomu —
   daje pełny dostęp do projektu.

> Claim działa w **nowych** tokenach. Poller loguje się na nowo przy
> każdym biegu, więc nic więcej nie trzeba robić. Jeśli bot był
> zalogowany w przeglądarce, musi się wylogować i zalogować ponownie.

## Krok 3. Dodaj sekrety w GitHub

Repo → **Settings → Secrets and variables → Actions → New repository secret**:

| Sekret | Wartość (skąd) |
|---|---|
| `FIREBASE_WEB_API_KEY` | Firebase Console → Ustawienia projektu → Ogólne → **Web API Key**. Uwaga: ten klucz jest już publiczny w `index.html` — sam w sobie nie daje dostępu bez hasła bota. |
| `FIREBASE_BOT_EMAIL` | E-mail bota z kroku 1. |
| `FIREBASE_BOT_PASSWORD` | Hasło bota z kroku 1. |

Niczego z tego nie wpisuj w kodzie ani w commitach.

## Krok 4. Włącz Actions i uruchom pierwszy bieg

1. Upewnij się, że pliki `scripts/n01-poller.mjs`,
   `.github/workflows/n01-poller.yml` i `docs/n01-poller-setup.md`
   są na branchu `main` (workflow z cronem działa tylko z domyślnego
   brancha).
2. GitHub repo → **Settings → Actions → General** → upewnij się, że
   Actions są dozwolone.
3. **Actions → „n01 poller” → Run workflow → Run workflow.**
   Bez `match_id` zrobi sweep; z `match_id` (ID meczu z
   `upcomingMatches`, np. `-O...`) sprawdzi tylko ten jeden mecz.
4. Otwórz bieg i sprawdź logi: powinieneś zobaczyć
   `[poller] zalogowano bota (uid …)` oraz `[sweep] gotowe: …`.

## Krok 5. Jak sprawdzić, czy działa

- **Panel admina → 📡 Transmisja n01:** nowy pasek „Poller n01”
  pokazuje `aktywny — ostatnia aktualizacja … (x s temu), źródło:
  github-actions, bieg: …`. Jeśli jest „NIEŚWIEŻY” albo „brak danych”,
  patrz „Rozwiązywanie problemów”.
- **Firebase Console → Realtime Database → `liveScore/poller`:**
  `updatedAt` (milisekundy), `source: "github-actions"`,
  `runId`, `matchId`, `lastError` (null, gdy wszystko gra).
- **W trakcie meczu:** kliknij „Start transmisji” jak dotąd.
  W ciągu 5 minut (najbliższy bieg crona) poller przejmie transmisję
  — overlay (`#overlay`) i zakładka „Na żywo” zaczną pokazywać wynik
  z `liveScore/data`, a karta admina może zostać zamknięta.
- **Po meczu:** w „Oczekujących Protokołach Meczowych” pojawi się
  protokół z dopiskiem, że został uzupełniony automatycznie
  (`reportAuto: true`). Sprawdź go i zatwierdź jak zwykle.

## Co się dzieje, gdy mecz skończy się bez live

Co 5 minut poller robi **sweep**: przechodzi mecze z
`upcomingMatches` bez `reportData`, których obaj gracze mają kody n01,
i dla każdego próbuje kandydatury `tmid` (rundy `rr_0..rr_5`, obie
kolejności graczy). Jeśli endpoint n01 zwróci zakończony mecz, poller
zapisuje `liveScore/summaries/{matchId}` i protokół
(`reportData`, `reported: true`, `reportAuto: true`) oraz wysyła
powiadomienia do obu graczy — dokładnie tak, jak robiła to przeglądarka.
Mecz nieukończony w n01 jest pomijany (nic nie jest zapisywane).

Źródłem prawdy jest **tylko** endpoint `lbc match_view`
(`legData`/`statsData`) dla konkretnego `tmid` — poller **nie czyta
tabeli HTML turnieju**. To celowe: w odczycie z 09.12.2026 tabela
pokazywała 33 mecze, a lista wyników 31 (m.in. Kuba Smycz – Maciek
Ryncarz 3-1 tylko w tabeli, Kacper – Tymek raz 2-2, raz 3-1), a do
tego był testowy wpis „ALD TEST” (gracze „1” i „2”, 0-0) — sweep
takie wpisy ignoruje.

## Fallback przeglądarkowy

Jeśli poller nie zgłasza się od ponad **90 s** (np. GitHub ma opóźnienie
albo bieg się wysypał), przeglądarka admina **sama wznawia** pobieranie
z n01, gdy transmisja jest aktywna — dokładnie tak jak dawniej.
Gdy poller jest świeży (aktualizacja < 90 s), przeglądarka tylko
wyświetla wynik i **nie dubluje** odpytywania n01. Ostrzeżenie
o braku odpowiedzi pojawia się tylko wtedy, gdy nie działa ani poller,
ani przeglądarka.

## Ograniczenia (uczciwie)

- **Cron GitHub Actions to minimum 5 minut** — dlatego bieg z aktywną
  transmisją kręci pętlę live przez maks. ~50 minut. Start transmisji
  może więc ruszyć z opóźnieniem do 5 minut po kliknięciu „Start”
  (potem wynik odświeża się co ~5 s, jak dawniej).
- **GitHub nie gwarantuje punktualnego startu biegu** — w godzinach
  szczytu bieg crona może wystartować później.
- **Opóźnienie live to sekundy, nie milisekundy** — poller odpytuje
  n01 co 5 s w trakcie biegu.
- **Endpoint n01 (`lbc …/n01_user.php?cmd=match_view`) jest nieoficjalny**
  — jeśli n01 zmieni format odpowiedzi, `parseN01` może przestać działać
  i trzeba będzie go poprawić (jest przeniesiony 1:1 ze strony).
- **Zakres rund `rr_0..rr_5` przejęto z kodu strony.** Liga ma
  13 zawodników (round robin, Best of 4, potem playoff Top 8) —
  jeśli n01 numeruje rundy powyżej `rr_5`, trzeba będzie rozszerzyć
  `liveCandidates()` w `scripts/n01-poller.mjs` i w `index.html`.
- **Limit biegu to 60 minut** (timeout workflow). Mecz dłuższy niż
  ~50 minut przejmuje kolejny bieg crona — transmisja może na chwilę
  „mrugnąć” (do 5 minut przerwy między biegami), a overlay pokaże
  ostatni znany wynik.

## Rozwiązywanie problemów

| Objaw | Co to znaczy / co zrobić |
|---|---|
| Bieg pada na `Firebase signIn failed … EMAIL_NOT_FOUND / INVALID_PASSWORD` | Zły e-mail lub hasło bota w sekretach. Sprawdź sekrety (krok 3) i czy bot istnieje w Authentication. |
| `RTDB … failed (401 / PERMISSION_DENIED)` przy zapisie | Bot nie ma dostępu do bazy. Najpierw upewnij się, że claim `admin` jest nadany (krok 2, `--check`). Jeśli claim jest, a błąd zostaje — reguły RTDB wymagają czegoś innego; reguł nie ma w repo, więc trzeba je podejrzeć w Firebase Console → Realtime Database → Reguły. |
| `liveScore/poller.lastError: "Brak danych z n01"` | Poller nie znalazł meczu dla żadnej kandydatury `tmid`. Sprawdź prefiks turnieju (`liveScore/config/prefix`, domyślnie `t_30JY_2230`) i kody graczy (`users/{uid}/n01Code`). |
| Panel pokazuje „Poller n01: NIEŚWIEŻY” | Ostatni bieg był ponad 90 s temu. Sprawdź w Actions, czy biegi się wykonują i czy nie padają na błędzie. Przeglądarka admina przejmuje transmisję jako fallback. |
| Protokół się nie dopisał po meczu bez live | Sprawdź, czy obaj gracze mają kody n01, czy mecz nie jest wpisem testowym i czy w logach biegu jest linia `[sweep]` dla tego meczu. Jeśli n01 nie zwrócił dla niego `legData` (np. mecz był w rundzie powyżej `rr_5`), patrz „Ograniczenia”. |
| Protokół dopisał się, ale z błędnym wynikiem | Porównaj z `liveScore/summaries/{matchId}` w bazie i z meczem w n01. Protokół czeka na zatwierdzenie — popraw go ręcznie przed zatwierdzeniem. |

## Testy (bez Firebase i bez prawdziwego n01)

```bash
node --check scripts/n01-poller.mjs
node --test scripts/n01-poller.test.mjs
```

Testy działają tylko na mocku odpowiedzi n01 (mecz 3-1, legi, średnie
z `ppr` i z `allScore/allDarts`, mapowanie do `reportData`, odrzucanie
wpisu testowego). Prawdziwego endpointu n01 ani Firebase **nie
wywoływano** przy testach — pierwszy bieg z workflow_dispatch
(z `match_id` zakończonego meczu) jest testem na żywym systemie.
