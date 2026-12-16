# Bag overskriften

En Chrome-udvidelse, der beholder de originale overskrifter og viser artiklens titel og beskrivelse nedenunder. Den understøtter Ekstra Bladet, Berlingske, B.T., DR, TV 2, Politiken, Jyllands-Posten og Weekendavisen.

Teksten kommer fra nyhedsmediets metadata – først almindelige metadata som `og:title` og derefter strukturerede artikeldata som JSON-LD. Hvis de findes, vises også en anden artikeloverskrift, forfatter og udgivelsestid. Det er ikke en AI-genereret opsummering og er ikke nødvendigvis fri for clickbait eller en fuldstændig gengivelse af artiklen. Kilden står på hvert kort. Hvis titel eller metadata mangler eller ikke kan hentes, bruges teksten fra URL'en som reserve, f.eks. `saetter` i stedet for `sætter`.

## Installation og brug

1. Åbn `chrome://extensions` i Chrome, og aktivér **Udviklertilstand**.
2. Vælg **Indlæs udpakket**, og vælg denne mappe. Godkend Chromes adgang til de understøttede nyhedsmedier.
3. Genindlæs allerede åbne faner på medierne.

Udvidelsen er automatisk slået til på de otte understøttede medier, men ændrer ikke andre websites. Klik på udvidelsens ikon for at slå den fra eller til for det konkrete værtsnavn, f.eks. `ekstrabladet.dk` eller `www.berlingske.dk`. Åbne faner for dette værtsnavn opdateres, og valget huskes. Fravalg stopper udvidelsens behandling på værtsnavnet; det fjerner ikke Chromes allerede godkendte værtstilladelse. Den kan administreres i Chromes udvidelsesindstillinger.

Ved opgradering fra den tidligere version skal udvidelsen genindlæses på `chrome://extensions` og de åbne faner genindlæses. Chrome kan kræve, at du godkender de udvidede værtstilladelser, før udvidelsen kan bruges. Tidligere fejl kan stå i Chromes fejlliste; vælg **Ryd alle** på fejlsiden for at se nye fejl.

## Privatliv og metadata

Udvidelsen henter artikelsidens HTML, når et artikelkort nærmer sig det synlige område. Det sker uden cookies og med højst tre samtidige forespørgsler pr. fane. Avisen kan registrere forespørgslerne som andre besøg på sin server, herunder som læste eller sete artikler. Svaret kan afvige fra det, du ser som indlogget. Udvidelsen omgår ikke betalingsmure og sender ingen data til en AI- eller anden tredjepartstjeneste.

Flyttede artikler følges kun, når den nye adresse har præcis samme HTTPS-origin som den oprindelige artikel. Omdirigeringer til andre origins følges ikke; i stedet forklares det på kortet. På TV 2 kan forsiden linke til artikler på andre TV 2-værtsnavne, f.eks. `nyheder.tv2.dk`, som udvidelsen i så fald henter direkte. Det ændrer ikke til/fravalget på disse værtsnavne.

Udtrukne titler, beskrivelser, forfattere og udgivelsestider samt artikeladresser gemmes lokalt i Chrome, så de kan genbruges på tværs af faner og sidebesøg. Maksimalt 200 poster genbruges i én time. Udløbne poster ryddes automatisk, når Chrome kører; oprydningen kan blive forsinket, når Chrome er lukket eller computeren sover. Hele artikelsider gemmes ikke i udvidelsens cache. Chromes egne browserdata kan ryddes via Chrome.

Kun genkendelige artikelkort ændres, også når de tilføjes efter sidens indlæsning. På liveartikler kan metadata beskrive den samlede liveblog frem for den enkelte nyhed på forsiden.
På Ekstra Bladet og B.T. dæmpes de store, responsive originaloverskrifter til cirka halvdelen, mens udvidelsen er aktiv. Originalteksten ændres ikke, og størrelsen gendannes, når den slås fra.

## Test

Med Node.js 22 eller nyere:

```powershell
node --test tests\*.test.js
node tests\browser.e2e.js
```

Browser-testen starter en isoleret headless Chrome-profil og tester de faktiske websites, herunder metadata, de to flyttede Ekstra Bladet-artikler, cache og til/fravalg. Den kræver internetadgang og kan påvirkes af ændrede artikler, samtykkesider eller netværksfejl. Den installerer den udpakkede udvidelse i testprofilen og tester ikke Chromes installations- eller tilladelsesdialoger. Sæt miljøvariablen `CHROME_PATH`, hvis Chrome ikke ligger på standardplaceringen.
