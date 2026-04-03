/*
 * ============================================================
 *  GreenPulse — ESP32 Plant Monitoring Station  v2.0
 *  Sensors  : DHT11 · MQ135 · Soil Moisture
 *  Actuators: Water Pump (Relay 1) · Fan (Relay 2)
 *  Protocol : Serial 115200 baud, JSON lines over USB
 * ============================================================
 *
 *  WIRING:
 *    DHT11 DATA     → GPIO 4
 *    Soil AO        → GPIO 34  (ADC1)
 *    MQ135 AO       → GPIO 35  (ADC1)
 *    Relay 1 IN     → GPIO 26  (Pump)
 *    Relay 2 IN     → GPIO 27  (Fan)
 *
 *  SERIAL PROTOCOL  (ESP32 → PC, 1 Hz):
 *    {"t":23.5,"h":65.2,"s":42,"a":380,"pump":false,"fan":false,
 *     "pumpAuto":true,"fanAuto":true,"pumpReason":"","fanReason":"","ts":12345}
 *
 *  COMMANDS  (PC → ESP32, single char):
 *    'P' = toggle pump (→ manual)   'F' = toggle fan (→ manual)
 *    'p' = pump ON  (manual)        'f' = fan  ON  (manual)
 *    'x' = pump OFF (manual)        'y' = fan  OFF (manual)
 *    'A' = pump → AUTO              'B' = fan  → AUTO
 *    'M' = pump → MANUAL            'N' = fan  → MANUAL
 *    'S' = request immediate status
 *
 * ── AUTO LOGIC ───────────────────────────────────────────────
 *
 *  PUMP:
 *    ON  when soil moisture % < SOIL_DRY_THRESHOLD
 *    OFF when soil moisture % > SOIL_WET_THRESHOLD
 *    (hysteresis band: holds last state between the two values)
 *
 *  FAN turns ON when ANY of these is true:
 *    • temperature  > TEMP_FAN_ON   (°C)
 *    • humidity     > HUM_FAN_ON    (%)
 *    • air quality  > AIR_FAN_ON    (ppm)
 *  FAN turns OFF only when ALL of these are true:
 *    • temperature  < TEMP_FAN_OFF
 *    • humidity     < HUM_FAN_OFF
 *    • air quality  < AIR_FAN_OFF
 */

#include <Arduino.h>
#include <DHT.h>

// ─── Pin Definitions ──────────────────────────────────────────
#define DHT_PIN         4
#define DHT_TYPE        DHT11
#define SOIL_PIN        34
#define MQ135_PIN       35
#define RELAY_PUMP_PIN  26    // active-LOW relay module
#define RELAY_FAN_PIN   27    // active-LOW relay module

// ─── Timing ───────────────────────────────────────────────────
#define SEND_INTERVAL      1000   // ms between telemetry frames
#define DHT_READ_INTERVAL  2100   // DHT11 minimum sample interval
#define AUTO_EVAL_INTERVAL 2000   // ms between automation evaluations

// ─── Automation Thresholds ────────────────────────────────────
// Pump — soil moisture %
#define SOIL_DRY_THRESHOLD  30    // pump ON  when soil < this
#define SOIL_WET_THRESHOLD  55    // pump OFF when soil > this

// Fan ON — any single trigger is enough
#define TEMP_FAN_ON   28.0f       // °C   too hot
#define HUM_FAN_ON    70.0f       // %    too humid
#define AIR_FAN_ON    700         // ppm  air quality poor

// Fan OFF — all conditions must be comfortable
#define TEMP_FAN_OFF  25.0f
#define HUM_FAN_OFF   60.0f
#define AIR_FAN_OFF   550

// ─── ADC Calibration ──────────────────────────────────────────
#define SOIL_DRY_ADC  3200        // raw ADC reading in dry air
#define SOIL_WET_ADC  1200        // raw ADC reading fully submerged

// ─── Globals ──────────────────────────────────────────────────
DHT dht(DHT_PIN, DHT_TYPE);

bool  pumpOn   = false;
bool  fanOn    = false;
bool  pumpAuto = true;    // both start in AUTO mode
bool  fanAuto  = true;

float lastTemp = 0.0f;
float lastHum  = 0.0f;

unsigned long lastSendTime  = 0;
unsigned long lastDHTRead   = 0;
unsigned long lastAutoEval  = 0;
unsigned long startTime     = 0;

// ─── Relay Helper ─────────────────────────────────────────────
void setRelay(uint8_t pin, bool state) {
  // Active-LOW: LOW = relay energised = device ON
  digitalWrite(pin, state ? LOW : HIGH);
}

// ─── Sensor Conversion ────────────────────────────────────────
int soilPercent(int raw) {
  return constrain(map(raw, SOIL_DRY_ADC, SOIL_WET_ADC, 0, 100), 0, 100);
}

int mq135PPM(int raw) {
  return constrain(map(raw, 0, 4095, 0, 1000), 0, 1000);
}

// ─── Automation Engine ────────────────────────────────────────
void evaluateAuto(int soilPct, float temp, float hum, int airPPM) {

  // ── Pump: hysteresis on soil moisture
  if (pumpAuto) {
    if (!pumpOn && soilPct < SOIL_DRY_THRESHOLD) {
      pumpOn = true;
      setRelay(RELAY_PUMP_PIN, true);
    } else if (pumpOn && soilPct > SOIL_WET_THRESHOLD) {
      pumpOn = false;
      setRelay(RELAY_PUMP_PIN, false);
    }
    // Between thresholds → hold current state (no flip)
  }

  // ── Fan: OR-to-on, AND-to-off (prevents flapping)
  if (fanAuto) {
    bool triggerOn =
      (temp   > TEMP_FAN_ON) ||
      (hum    > HUM_FAN_ON)  ||
      (airPPM > AIR_FAN_ON);

    bool clearToOff =
      (temp   < TEMP_FAN_OFF) &&
      (hum    < HUM_FAN_OFF)  &&
      (airPPM < AIR_FAN_OFF);

    if (!fanOn && triggerOn) {
      fanOn = true;
      setRelay(RELAY_FAN_PIN, true);
    } else if (fanOn && clearToOff) {
      fanOn = false;
      setRelay(RELAY_FAN_PIN, false);
    }
  }
}

// ─── JSON Broadcast ───────────────────────────────────────────
void sendJSON(int soilPct, int airPPM) {
  Serial.print(F("{\"t\":"));       Serial.print(lastTemp, 1);
  Serial.print(F(",\"h\":"));       Serial.print(lastHum,  1);
  Serial.print(F(",\"s\":"));       Serial.print(soilPct);
  Serial.print(F(",\"a\":"));       Serial.print(airPPM);
  Serial.print(F(",\"pump\":"));    Serial.print(pumpOn   ? F("true") : F("false"));
  Serial.print(F(",\"fan\":"));     Serial.print(fanOn    ? F("true") : F("false"));
  Serial.print(F(",\"pumpAuto\":")); Serial.print(pumpAuto ? F("true") : F("false"));
  Serial.print(F(",\"fanAuto\":"));  Serial.print(fanAuto  ? F("true") : F("false"));

  // Why is the pump on? (dashboard uses this for hints)
  Serial.print(F(",\"pumpReason\":\""));
  if (pumpOn) {
    Serial.print(pumpAuto ? F("soil_dry") : F("manual"));
  }
  Serial.print(F("\""));

  // Why is the fan on?
  Serial.print(F(",\"fanReason\":\""));
  if (fanOn) {
    if (!fanAuto) {
      Serial.print(F("manual"));
    } else if (lastTemp > TEMP_FAN_ON) {
      Serial.print(F("temp"));
    } else if (lastHum > HUM_FAN_ON) {
      Serial.print(F("humidity"));
    } else {
      Serial.print(F("air"));
    }
  }
  Serial.print(F("\""));

  Serial.print(F(",\"ts\":"));       Serial.print(millis() - startTime);
  Serial.println(F("}"));
}

// ─── Command Handler ──────────────────────────────────────────
void handleCommand(char cmd) {
  switch (cmd) {
    // Manual overrides (auto→manual mode when you use them)
    case 'P': pumpAuto=false; pumpOn=!pumpOn; setRelay(RELAY_PUMP_PIN, pumpOn); break;
    case 'F': fanAuto=false;  fanOn=!fanOn;   setRelay(RELAY_FAN_PIN,  fanOn);  break;
    case 'p': pumpAuto=false; pumpOn=true;  setRelay(RELAY_PUMP_PIN, true);  break;
    case 'f': fanAuto=false;  fanOn=true;   setRelay(RELAY_FAN_PIN,  true);  break;
    case 'x': pumpAuto=false; pumpOn=false; setRelay(RELAY_PUMP_PIN, false); break;
    case 'y': fanAuto=false;  fanOn=false;  setRelay(RELAY_FAN_PIN,  false); break;
    // Mode switches
    case 'A': pumpAuto = true;  break;
    case 'B': fanAuto  = true;  break;
    case 'M': pumpAuto = false; break;
    case 'N': fanAuto  = false; break;
    // Immediate status
    case 'S': {
      int sp = soilPercent(analogRead(SOIL_PIN));
      int ap = mq135PPM(analogRead(MQ135_PIN));
      sendJSON(sp, ap);
      break;
    }
    default: break;
  }
}

// ─── Setup ────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  while (!Serial) delay(10);

  dht.begin();

  pinMode(RELAY_PUMP_PIN, OUTPUT);
  pinMode(RELAY_FAN_PIN,  OUTPUT);
  setRelay(RELAY_PUMP_PIN, false);
  setRelay(RELAY_FAN_PIN,  false);

  startTime = millis();
  Serial.println(F("{\"boot\":true,\"version\":\"2.0.0\",\"device\":\"GreenPulse\"}"));
}

// ─── Loop ─────────────────────────────────────────────────────
void loop() {
  unsigned long now = millis();

  // DHT11 (slow sensor — throttled)
  if (now - lastDHTRead >= DHT_READ_INTERVAL) {
    float t = dht.readTemperature();
    float h = dht.readHumidity();
    if (!isnan(t)) lastTemp = t;
    if (!isnan(h)) lastHum  = h;
    lastDHTRead = now;
  }

  // ADC sensors
  int soilPct = soilPercent(analogRead(SOIL_PIN));
  int aqPPM   = mq135PPM(analogRead(MQ135_PIN));

  // Run automation engine
  if (now - lastAutoEval >= AUTO_EVAL_INTERVAL) {
    evaluateAuto(soilPct, lastTemp, lastHum, aqPPM);
    lastAutoEval = now;
  }

  // Telemetry broadcast
  if (now - lastSendTime >= SEND_INTERVAL) {
    sendJSON(soilPct, aqPPM);
    lastSendTime = now;
  }

  // Serial commands (non-blocking)
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    handleCommand(c);
  }
}
