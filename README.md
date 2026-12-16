# Bag overskriften

En Chrome-udvidelse, der beholder de originale overskrifter og tilføjer artiklens titel og beskrivelse fra metadata nedenunder. Den understøtter Ekstra Bladet, Berlingske, B.T., DR, TV 2, Politiken, Jyllands-Posten og Weekendavisen. Beskrivelserne kommer fra nyhedsmediet og er ikke nødvendigvis fri for clickbait eller en fuldstændig gengivelse af artiklen. Hvis metadata mangler eller ikke kan hentes, bruges teksten fra URL'en som reserve, f.eks. `saetter` i stedet for `sætter`.

Udvidelsen henter selve artikelsidens HTML fra det aktiverede website, når et artikelkort nærmer sig det synlige område. Forespørgslerne sker uden cookies, maksimalt tre ad gangen, og metadata genbruges på siden. Avisen kan registrere forespørgslerne som andre besøg på deres server. Artikelsiderne kan blive registreret som læst eller set af tjenesten, og nyhedssitet kan give svar, der afviger fra det, du ser, når du er logget ind. Udvidelsen omgår ikke betalingsmure. Ingen oplysninger sendes til en AI- eller anden tredjepartstjeneste.

Hvis en artikeladresse omdirigerer til en anden adresse, følger udvidelsen ikke omdirigeringen. Dermed sendes der ikke automatisk forespørgsler til et andet website. I stedet viser den, at artiklen er flyttet, og bruger teksten fra det oprindelige link. Andre fejl ved metadatahentning vises også på artikelkortet.

På TV 2 kan artikler ligge på et andet TV 2-værtsnavn, f.eks. `nyheder.tv2.dk`; udvidelsen henter i så fald metadata derfra, når det aktiverede website linker dertil. Det aktiverer ikke udvidelsen på dette værtsnavn.

## Installation

1. Åbn `chrome://extensions` i Chrome.
2. Aktivér **Udviklertilstand**.
3. Vælg **Indlæs udpakket**, og vælg denne mappe.
4. Åbn et understøttet website, klik på udvidelsens ikon, og vælg **Slå til på dette website**. Godkend Chromes anmodning om adgang. Aktivér hvert website separat.

Hvis udvidelsen allerede er installeret, så tryk på genindlæsningsikonet for den på `chrome://extensions` og genindlæs de åbne faner på de understøttede websites.
Chromes fejlliste kan vise fejl fra en tidligere version. Brug **Ryd alle** på udvidelsens fejlside efter genindlæsning for at se, om der opstår nye fejl.

Udvidelsen er slået fra, indtil du aktiverer den. Adgangen og indstillingen gælder kun det konkrete værtsnavn, du aktiverer, f.eks. `ekstrabladet.dk` eller `www.berlingske.dk`. Ved aktivering opdateres den aktuelle fane med det samme; andre allerede åbne faner skal genindlæses. Klik på ikonet igen for at slå den fra og gendanne overskrifterne på de åbne faner for dette værtsnavn.

Kun genkendelige artikelkort på det aktiverede værtsnavn ændres. Udvidelsen understøtter også kort, der tilføjes efter sidens indlæsning. Andre websites ændres ikke. På liveartikler kan metadata beskrive den samlede liveblog frem for den enkelte nyhed på forsiden.

## Test

Kør `node --test tests\*.test.js` for at teste aktivering, deaktivering og håndtering af artikelmetadata.
