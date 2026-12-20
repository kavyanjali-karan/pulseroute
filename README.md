\# PulseRoute



\*\*Winter thermal safety and a crowd-verified warm-stop grid for last-mile delivery riders.\*\*



Built for the WeMakeDevs x AWS Builder Center \*\*Winter Hacks\*\* (17-20 December 2026).



\*\*Live AWS PartyRock co-pilot (no login needed to try it):\*\*

https://partyrock.aws/u/Kavyanjali/y86JkO8Wn2I4/PulseRoute-Rider-Co-Pilot-Safety-Assistant



\## The problem



Delivery riders in north and east India work through winter nights on open two-wheelers. Cold air at speed (wind chill), fog that cuts visibility to tens of metres, and heavy PM2.5 all stack up, and long shifts make each one worse. Riders have no simple way to see their combined risk, and no reliable list of places that are actually open and warm at 2 AM. Fleet managers have no view of which corridors are dangerous right now.



\## What PulseRoute does



\*\*Rider Co-Pilot tab\*\*

\- Uses your GPS (or one of four corridors: Bhubaneswar NH-16, Delhi NCR Ring Road, Kanpur GT Road, Lucknow Gomti Nagar) and fills in live temperature, visibility and PM2.5.

\- Computes apparent wind chill from your speed, then a 0-100 Thermal and Visibility Fatigue Score from wind chill, fog, air quality and hours into the shift.

\- Shows a risk level (LOW, MODERATE, HIGH, CRITICAL), safe remaining riding minutes and a 3-bullet safety and recovery brief.

\- Lists real warm stops within 5 km: 24/7 fuel stations and pharmacies, hospitals, police stations, and cafes or dhabas whose listed hours include 2 AM. Each has a confidence score, a Directions link and an "I'm here, it's open" button.

\- Riders can pin a stop they found. A rider-pinned stop lives for 2 hours (DynamoDB TTL) unless someone verifies it again, and rider-verified confidence fades with a one-hour half-life.

\- Three "what-if" scenarios (for example 2:00 AM Dense Fog Shift) let you test the score on a harsh night. They are labelled as not live and are never sent to the fleet view.



\*\*Fleet Control Tower tab\*\*

\- Live conditions and risk for all four corridors, scored for a reference ride, with a suggested dispatch action.

\- Check-ins that riders chose to share (random rider code, corridor and numbers only, never GPS), expiring after 2 hours.



\## Architecture



```mermaid

flowchart LR

&#x20;   Rider\["Rider phone browser<br/>React + Tailwind"] -->|REST| API\["FastAPI backend<br/>Python"]

&#x20;   Fleet\["Fleet dispatcher view<br/>React + Tailwind"] -->|REST| API

&#x20;   API -->|"boto3 (AWS SDK for Python)"| DDB\[("Amazon DynamoDB Local<br/>TTL on expires\_at")]

&#x20;   API -->|live weather and PM2.5| OM\["Open-Meteo"]

&#x20;   API -->|night-open places| OSM\["OpenStreetMap<br/>via Overpass API"]

&#x20;   Rider -.->|link| PR\["AWS PartyRock co-pilot<br/>Amazon Bedrock"]

```



\## Where AWS fits



| AWS piece | How PulseRoute uses it |

|---|---|

| \*\*AWS PartyRock\*\* (Amazon Bedrock playground) | A public, shareable GenAI co-pilot: an inputs form, a scoring widget that follows the same scoring rules as the backend, a 3-bullet safety brief widget and a chatbot. |

| \*\*boto3\*\*, the open-source AWS SDK for Python | Every database call in `backend/main.py` goes through boto3. |

| \*\*Amazon DynamoDB Local\*\*, AWS's downloadable DynamoDB | Two tables (`PulseRouteWarmNodes`, `PulseRouteTelemetry`) created with `PAY\_PER\_REQUEST` billing and \*\*Time to Live enabled on `expires\_at`\*\*. Warm-nodes and rider check-ins expire on their own. |



Moving to the cloud only changes the `database()` function in `backend/main.py`: drop the local `endpoint\_url` and placeholder keys and use real AWS credentials, and the same boto3 code talks to Amazon DynamoDB. This submission runs locally and is not deployed on a paid AWS account.



\## Data sources, and how honest they are



\- \*\*Weather and air quality:\*\* \[Open-Meteo](https://open-meteo.com/) (CC BY 4.0, free for non-commercial use), which includes Copernicus Atmosphere Monitoring Service model data. These are \*\*model estimates, not sensor readings\*\*, and the app says so. Riders can override any number.

\- \*\*Places:\*\* \[OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL) through the public Overpass API, with a backup server and caching so we stay within fair use. Listings can be out of date or missing, so a place's starting confidence depends on how good its listing is (for example 70% for a 24/7 tag, 30% when no hours are listed) and rises when riders confirm it.

\- \*\*Rider reports:\*\* what riders pin and verify.

\- \*\*No made-up data.\*\* There are no seeded places or simulated riders. An empty list means nothing is listed nearby yet.



\## Run it locally (Windows, PowerShell)



You need Python 3.10+, Node.js LTS and Java 17+.



\*\*1. DynamoDB Local\*\* (leave this window open). Download and extract AWS's `dynamodb\_local\_latest.zip` from the \[DynamoDB Local docs](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html), then:

```powershell

cd dynamodb\_local

java "-Djava.library.path=./DynamoDBLocal\_lib" -jar DynamoDBLocal.jar -sharedDb

```



\*\*2. Backend\*\* (new window, from the repository folder):

```powershell

cd backend

python -m venv .venv

.\\.venv\\Scripts\\Activate.ps1

pip install -r requirements.txt

pytest -q

uvicorn main:app --port 8001

```



\*\*3. Frontend\*\* (new window):

```powershell

cd frontend

npm install

npm run dev

```

Open http://localhost:5173.



\*\*4. Check AWS and the live data sources\*\* (backend window, venv active):

```powershell

python check\_aws.py

python check\_sources.py

```

`check\_aws.py` prints the DynamoDB tables, their TTL setting and item counts.



\## Tests



`pytest -q` runs 9 tests covering the wind-chill and score maths, the confidence decay, OpenStreetMap opening-hours parsing, caching and server fallback.



\## AI tools disclosure



This project was planned and built with \*\*Claude\*\* (Anthropic), used as a coding assistant for the backend, the frontend, the tests and this README. The idea, direction, testing on a real machine and every decision about scope were mine. The PartyRock app is built on AWS PartyRock.



\## Limits and roadmap



This is an awareness tool, \*\*not medical or road-safety advice\*\*. The 0-100 score is a simple project heuristic that has not been validated by an occupational-safety expert. In an emergency call 112.



Next steps for a real rollout:

1\. Hourly forecast ("fog from 1 to 6 AM") so dispatchers can plan shifts.

2\. Accept a rider's confirmation only when their GPS is near the stop, and add an "It's closed" report.

3\. Government air-quality station readings (via OpenAQ) instead of modelled PM2.5.

4\. Installable offline-friendly phone app in Hindi and Odia, with a spoken warning at HIGH risk.

5\. Fleet accounts so each company sees only its own riders, with a privacy policy that follows India's DPDP Act for location data.

6\. Deploy on AWS (DynamoDB, a container or Lambda for the API, and HTTPS so phone GPS works) and use a self-hosted OpenStreetMap service instead of the public one.



\## Credits



Weather and air quality by \[Open-Meteo.com](https://open-meteo.com/). Map data (c) \[OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL.



