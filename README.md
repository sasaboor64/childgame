# Motu's Samosa Party 🥟

A silly catching game for kids (made for a 6-year-old). Drag Motu left and right to catch
falling samosas, jalebis and laddoos. Watch out for spicy chillies 🌶 and slippery bananas 🍌.

- Every snack makes Motu fatter, and every 8 snacks he does a giant **BURRRP!**
- A chilli turns him red, steam comes out of his ears and he breathes fire.
- A banana peel makes him slip and spin.
- Golden samosa = +5, hearts give back a life, 10 catches in a row = double points.
- Motu (deep, slow voice) and Patlu (squeaky, fast voice) talk out loud in Hindi using the phone's speech engine.

## Sounds
All sound effects are original and live in `app/src/main/assets/sfx.js`. Each one is built from a model of how
the real sound is made, rendered into audio samples when the game starts, then played back like a sampler:
- crispy samosa crunch (bites + crust crackle), sticky jalebi squelch, soft laddoo munch, gulp
- a rough, throaty BURRRP, a flappy toot, banana squeak + slide whistle + thud + dizzy birds,
  chilli fire-whoosh + crackles + steam whistle, glockenspiel dings, heavy footsteps, food plops
- music: plucked-string melody, bass and tabla on a timer that runs off the audio clock
- 2-4 variations per sound plus small random pitch changes, so repeats don't sound robotic. Sounds
  pan left/right to follow Motu, and the music drops way down while the characters talk
- the ♪ button (top right) sets music to High, Medium, Low or Off; the game remembers your choice

### Use your own sound files
Drop audio files into `app/src/main/assets/sounds/` (e.g. `burp.mp3`, `crunch_1.mp3`, `say_yum.mp3`, `music.mp3`).
Each file replaces the built-in sound with the same name, and `say_*` files replace the spoken lines.
The full list of names is in `sounds/README.txt`. Push, and the next APK build includes them.

## Get the APK
Every push runs the **Build APK** GitHub Action. Download `SamosaParty.apk` from the
**Releases → latest** page on your phone, open it and allow "install unknown apps".

## Play in a browser
Open `app/src/main/assets/index.html` in any browser.

Characters are original drawings inspired by the cartoon, for private family fun only. Not for publishing.
