# AI tréner

Webová aplikácia pre fitnes trénerov. Každý tréner má vlastnú zónu so svojou značkou, klientmi, online predajom a AI.

| Adresa | Pre koho |
|---|---|
| `/admin` | správca platformy: zakladá trénerov, zapína služby, pridelí doménu |
| `/t/<adresa>` | verejná stránka trénera s balíkmi a formulárom |
| `/t/<adresa>/app` | prihlásenie, zóna trénera a aplikácia klienta |

## Nasadenie

Potrebujete server s Dockerom a doménu, ktorej DNS záznam A smeruje na server.

1. `cp .env.example .env` a vyplňte hodnoty.
2. `docker compose up -d --build`
3. `docker compose exec -e ADMIN_EMAIL=vy@priklad.sk -e ADMIN_PASSWORD='aspon-10-znakov' app npm run admin`
4. Otvorte `/admin`, vytvorte trénera a pošlite mu odkaz.

Vlastná doména trénera: záznam A nasmerujte na server a doménu zapíšte v `/admin`. Certifikát sa vydá sám.

Záloha: `docker compose exec db pg_dump -U postgres trener > zaloha.sql`

## Vývoj

`DATABASE_URL=postgres://... npm start` a `npm test`. **Testy vymažú databázu, na ktorú ukazuje `DATABASE_URL`.**

`python3 demo/build.py <priečinok>` zostaví ukážku bez servera z rovnakých obrazoviek, s vymyslenými klientmi.

## Ako funguje AI

- Úlohy idú cez tabuľku `jobs`, takže prežijú reštart. Po troch neúspechoch dostane upozornenie tréner.
- Predvolený model je `claude-opus-5-6`, zmeníte ho cez `AI_MODEL`. Vyžaduje 30-dňové uchovávanie údajov u Anthropic.
- Meno a e-mail z profilu sa do AI neposielajú. Texty správ, zdravotné obmedzenia, hmotnosť a strava áno.
- Bolesť, zranenia a podobné správy AI nerieši, dostane ich tréner.

## Čo v tejto verzii nie je

Platby v aplikácii, odosielanie e-mailov (odkazy a ponuky sa kopírujú), upozornenia na zamknutú obrazovku telefónu, aplikácie v App Store a Google Play, napojenie hodiniek.
