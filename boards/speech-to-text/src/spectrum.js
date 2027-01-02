// Two pictures of speech: how loud it is, and which frequencies are in it. Both show all of it over the whole width, so a
// place in a picture is a moment of the recording.

const SIZE = 1024; // samples of one analysis
const HOP = 512; // samples between two of them: one column of the picture
const ROWS = 128; // of the picture, 4 frequencies of the analysis each
const MAX_COLUMNS = 1900; // a minute
const FLOOR = -80; // decibels that are still seen
const RANGE = 72;
const LINES = [2, 4, 6]; // kHz

const COLORS = { ground: "--pk-field", line: "--pk-border", label: "--pk-text-muted", accent: "--pk-accent", strong: "--pk-text-strong", cursor: "--pk-warning" };

const hann = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (SIZE - 1)));

/** Fast Fourier transform, in place. */
function transform(real, imaginary) {
    const n = real.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) [real[i], real[j]] = [real[j], real[i]]; // the imaginary part is all zero yet
    }
    for (let length = 2; length <= n; length <<= 1) {
        const angle = (-2 * Math.PI) / length;
        const half = length / 2;
        for (let j = 0; j < half; j++) {
            const cos = Math.cos(angle * j);
            const sin = Math.sin(angle * j);
            for (let a = j; a < n; a += length) {
                const b = a + half;
                const r = cos * real[b] - sin * imaginary[b];
                const i = cos * imaginary[b] + sin * real[b];
                real[b] = real[a] - r;
                imaginary[b] = imaginary[a] - i;
                real[a] += r;
                imaginary[a] += i;
            }
        }
    }
}

export class Spectrum {
    columns = 0;
    levels = new Uint8Array(MAX_COLUMNS * ROWS); // 0 to 255, for each column its rows from low to high
    loudness = new Float32Array(MAX_COLUMNS);

    constructor(wave, picture, sampleRate) {
        Object.assign(this, { wave, picture, sampleRate });
        this.probe = document.createElement("i");
        this.probe.hidden = true;
        document.body.append(this.probe);
        // What is drawn lies here in its own size, and is stretched to the canvas.
        this.buffer = new OffscreenCanvas(MAX_COLUMNS, ROWS).getContext("2d");
        window.persephone.onThemeChange(() => (this.palette = undefined));
    }

    /** A canvas takes only calculated colours, and some are written in a way that only a canvas can read. */
    readColors() {
        const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
        this.colors = {};
        const numbers = {};
        for (const [name, variable] of Object.entries(COLORS)) {
            this.probe.style.color = `var(${variable})`;
            this.colors[name] = getComputedStyle(this.probe).color;
            pixel.clearRect(0, 0, 1, 1);
            pixel.fillStyle = this.colors[name];
            pixel.fillRect(0, 0, 1, 1);
            numbers[name] = pixel.getImageData(0, 0, 1, 1).data;
        }
        // From the ground over the accent to the colour of strong text.
        this.palette = Array.from({ length: 256 }, (_, level) => {
            const at = level / 255;
            const [from, to, share] = at < 0.55 ? [numbers.ground, numbers.accent, at / 0.55] : [numbers.accent, numbers.strong, (at - 0.55) / 0.45];
            return [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * share);
        });
        this.painted = 0;
    }

    analyse(samples, length) {
        if (length < this.columns * HOP) this.columns = this.painted = 0; // another recording
        const real = new Float32Array(SIZE);
        const imaginary = new Float32Array(SIZE);
        while (this.columns < MAX_COLUMNS && this.columns * HOP + SIZE <= length) {
            const start = this.columns * HOP;
            let sum = 0;
            for (let i = 0; i < SIZE; i++) {
                const sample = samples[start + i] / 32768;
                sum += sample * sample;
                real[i] = sample * hann[i];
            }
            imaginary.fill(0);
            transform(real, imaginary);
            this.loudness[this.columns] = Math.sqrt(sum / SIZE);
            for (let row = 0; row < ROWS; row++) {
                const bin = row * 4;
                const decibels = 20 * Math.log10(Math.max(1e-5, Math.hypot(real[bin], imaginary[bin]) / (SIZE / 2)));
                this.levels[this.columns * ROWS + row] = Math.max(0, Math.min(255, ((decibels - FLOOR) / RANGE) * 255));
            }
            this.columns++;
        }
    }

    /** New columns, and all of them in a new theme. */
    paint() {
        const count = this.columns - this.painted;
        if (count <= 0) return;
        const image = new ImageData(count, ROWS);
        for (let column = 0; column < count; column++) {
            for (let row = 0; row < ROWS; row++) {
                const color = this.palette[this.levels[(this.painted + column) * ROWS + row]];
                const at = ((ROWS - 1 - row) * count + column) * 4;
                image.data.set(color, at);
                image.data[at + 3] = 255;
            }
        }
        this.buffer.putImageData(image, this.painted, 0);
        this.painted = this.columns;
    }

    /** `seconds`: how much the width shows. `position`: undefined for no cursor. */
    draw({ samples, length, seconds, position }) {
        if (!this.picture.clientWidth) return;
        if (length < this.columns * HOP) this.painted = 0;
        this.analyse(samples, length);
        if (!this.palette) this.readColors();
        this.paint();
        const shown = Math.max(1, (seconds * this.sampleRate) / HOP);
        this.drawPicture(shown);
        this.drawWave(shown);
        if (position === undefined) return;
        for (const canvas of [this.wave, this.picture]) {
            const context = canvas.getContext("2d");
            context.fillStyle = this.colors.cursor;
            context.fillRect(Math.min(canvas.clientWidth - 2, (position / seconds) * canvas.clientWidth), 0, 2, canvas.clientHeight);
        }
    }

    /** Ready to draw in CSS pixels. */
    begin(canvas) {
        const width = Math.round(canvas.clientWidth * devicePixelRatio);
        const height = Math.round(canvas.clientHeight * devicePixelRatio);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const context = canvas.getContext("2d");
        context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
        context.fillStyle = this.colors.ground;
        context.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
        return context;
    }

    drawPicture(shown) {
        const { clientWidth: width, clientHeight: height } = this.picture;
        const context = this.begin(this.picture);
        if (this.columns) context.drawImage(this.buffer.canvas, 0, 0, this.columns, ROWS, 0, 0, (this.columns / shown) * width, height);
        context.font = `12px ${getComputedStyle(this.picture).fontFamily}`;
        context.textBaseline = "bottom";
        for (const line of LINES) {
            const y = Math.round(height - (line * 1000 * height) / (this.sampleRate / 2));
            context.fillStyle = this.colors.line;
            context.fillRect(0, y, width, 1);
            context.fillStyle = this.colors.label;
            context.fillText(`${line} kHz`, 6, y);
        }
    }

    drawWave(shown) {
        const { clientWidth: width, clientHeight: height } = this.wave;
        const context = this.begin(this.wave);
        context.fillStyle = this.colors.accent;
        for (let x = 0; x < width; x++) {
            const first = Math.floor((x / width) * shown);
            if (first >= this.columns) break;
            const last = Math.min(this.columns, Math.max(first + 1, Math.floor(((x + 1) / width) * shown)));
            const loudest = Math.max(...this.loudness.subarray(first, last));
            const size = Math.max(1, Math.min(1, loudest * 5) * (height - 4));
            context.fillRect(x, (height - size) / 2, 1, size);
        }
    }
}
