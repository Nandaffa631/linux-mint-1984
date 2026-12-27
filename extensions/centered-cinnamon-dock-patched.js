const Main = imports.ui.main;
const Settings = imports.ui.settings;
const Mainloop = imports.mainloop;
const Meta = imports.gi.Meta;
const Clutter = imports.gi.Clutter;
const Tweener = imports.ui.tweener;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const ModalDialog = imports.ui.modalDialog;
const Gtk = imports.gi.Gtk;
const Gdk = imports.gi.Gdk;
const UUID = "centered-cinnamon-dock@mostlynick3";
const GLib = imports.gi.GLib;
const Gettext = imports.gettext;
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(str) {
    return Gettext.dgettext(UUID, str);
}

let globalSettings;
let panelStates = {};
let sizeCheckTimeout;
let pointerWatcher;
let workspaceSignal;
let actorAddedSignal;
let editModeSignal;
let displayStateSignal;
let isInEditMode = false;
let windowCreatedSignal;
let isTransitioningWorkspace = false;
let panelMenuItems = {};
let panelAddedSignal;
let windowStateChangedSignals = [];

const SCHEMA_VERSION = 2;

class FirstRunDialog {
    constructor() {
        this.dialog = new ModalDialog.ModalDialog();
        this.panelCheckboxes = {};
        
        this.dialog.connect('opened', () => {
            if (this.dialog._backgroundBin) {
                this.dialog._backgroundBin.reactive = true;
                this.dialog._backgroundBin.connect('button-press-event', (actor, event) => {
                    let [x, y] = event.get_coords();
                    let contentActor = this.dialog.contentLayout;
                    if (contentActor && !contentActor.contains(global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y))) {
                        this._close();
                        return Clutter.EVENT_STOP;
                    }
                    return Clutter.EVENT_PROPAGATE;
                });
            }
        });
        
        this._build();
    }
    
    _build() {
        let contentBox = new St.BoxLayout({
            vertical: true,
            style: 'padding: 10px; spacing: 10px;'
        });
        
        let title = new St.Label({
            text: _("Welcome to Centered Cinnamon Dock!"),
            style: 'font-size: 16pt; font-weight: bold; padding: 15px; color: #4a90d9; text-align: center;'
        });
        title.clutter_text.set_line_wrap(false);
        title.clutter_text.set_ellipsize(imports.gi.Pango.EllipsizeMode.NONE);
        contentBox.add(title, { x_fill: true, expand: true });
        
        let desc = new St.Label({
            text: _("Which panel(s) would you like to turn into a dock?"),
            style: 'padding: 10px; text-align: center;'
        });
        desc.clutter_text.set_line_wrap(true);
        desc.clutter_text.set_line_wrap_mode(imports.gi.Pango.WrapMode.WORD);
        contentBox.add(desc, { x_fill: true, expand: true });
        
        let panelsBox = new St.BoxLayout({
            vertical: true,
            style: 'spacing: 5px;'
        });
        
        Main.panelManager.panels.forEach(panel => {
            let panelId = getPanelIdentifier(panel);
            let location = getPanelLocation(panel);
            let monitor = Main.layoutManager.findMonitorForActor(panel.actor);
            let monitorIndex = monitor ? Main.layoutManager.monitors.indexOf(monitor) : 0;
            
            let settings = getPanelSettings(panelId);
            let isEnabled = settings.enabled || false;
            
            let box = new St.BoxLayout({ style: 'padding: 5px; spacing: 10px;' });
            let label = new St.Label({ text: `${location} (Monitor ${monitorIndex})` });
            let checkbox = new St.Button({
                style: 'width: 50px; height: 30px; background-color: ' + (isEnabled ? '#4a90d9' : '#666666') + '; border-radius: 15px;',
                toggle_mode: true,
                checked: isEnabled
            });
            checkbox.connect('clicked', () => {
                checkbox.set_style('width: 50px; height: 30px; background-color: ' + (checkbox.checked ? '#4a90d9' : '#666666') + '; border-radius: 15px;');
            });
            
            box.add(label, { x_fill: true, expand: true });
            box.add(checkbox, { x_fill: false, expand: false });
            panelsBox.add(box, { x_fill: true, expand: false });
            this.panelCheckboxes[panelId] = checkbox;
        });
        
        let scrollView = new St.ScrollView({
            style: 'max-height: 300px;',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC
        });
        scrollView.add_actor(panelsBox);
        
        contentBox.add(scrollView, { x_fill: true, expand: true });
        
        let desc2 = new St.Label({
            text: _("Right click any panel to change your mind or configure the docks later."),
            style: 'padding: 10px; text-align: center;'
        });
        desc2.clutter_text.set_line_wrap(true);
        desc2.clutter_text.set_line_wrap_mode(imports.gi.Pango.WrapMode.WORD);
        contentBox.add(desc2, { x_fill: true, expand: true });
        
        this.dialog.contentLayout.add(contentBox, { x_fill: true, expand: true });
        
        this.dialog.setButtons([
            { label: _('Skip'), action: () => this._close(), key: Clutter.KEY_Escape },
            { label: _('Enable'), action: () => this._apply(), key: Clutter.KEY_Return }
        ]);
    }

    _apply() {
        for (let panelId in this.panelCheckboxes) {
            if (this.panelCheckboxes[panelId].checked) {
                let settings = getPanelSettings(panelId);
                settings.enabled = true;
                savePanelSettings(panelId, settings);
            }
        }
        
        try {
            let allSettings = globalSettings.getValue("panel-settings");
            allSettings.welcomeShown = true;
            globalSettings.setValue("panel-settings", allSettings);
        } catch(e) {}
        
        this.dialog.close();
        Mainloop.timeout_add(100, () => { 
            initializePanels(); 
            addPanelMenuItems(); 
            return false; 
        });
    }
    
    _close() {
        try {
            let allSettings = globalSettings.getValue("panel-settings");
            allSettings.welcomeShown = true;
            globalSettings.setValue("panel-settings", allSettings);
        } catch(e) {}
        
        this.dialog.close();
    }
    
    open() {
        this.dialog.open();
    }
}

class PanelSettingsDialog {
    constructor(panel) {
        this._init(panel);
    }
    
    _init(panel) {
        this.panel = panel;
        this.panelId = getPanelIdentifier(panel);
        this.location = getPanelLocation(panel);
        this.settings = getPanelSettings(this.panelId);
        
        this._createDialog();
    }
    
    _createDialog() {
        let monitor = Main.layoutManager.findMonitorForActor(this.panel.actor);
        let monitorIndex = monitor ? Main.layoutManager.monitors.indexOf(monitor) : 0;
        
        let maxWidth = Math.floor(monitor.width * 0.5);
        let maxHeight = Math.floor(monitor.height * 0.6);
        
        this.dialog = new ModalDialog.ModalDialog();
        
        let locationName;
        if (this.location === "bottom") {
            locationName = _("Bottom Panel (Monitor %d)").replace("%d", monitorIndex);
        } else if (this.location === "top") {
            locationName = _("Top Panel (Monitor %d)").replace("%d", monitorIndex);
        } else if (this.location === "left") {
            locationName = _("Left Panel (Monitor %d)").replace("%d", monitorIndex);
        } else if (this.location === "right") {
            locationName = _("Right Panel (Monitor %d)").replace("%d", monitorIndex);
        }
        
        let title = new St.Label({
            text: _("Centered Dock Settings") + "\n" + locationName,
            style: 'font-size: 14pt; font-weight: bold; padding: 10px;'
        });
        this.dialog.contentLayout.add(title);
        
        let scrollView = new St.ScrollView({
            style: `max-height: ${maxHeight}px; max-width: ${maxWidth}px; min-width: 500px; padding: 10px;`,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC
        });
        
        this.contentBox = new St.BoxLayout({
            vertical: true,
            style: 'padding: 10px; spacing: 10px;'
        });
        
        scrollView.add_actor(this.contentBox);
        this.dialog.contentLayout.add(scrollView);
        
        this._buildSettings();
        
        this.dialog.setButtons([
            {
                label: _('Cancel'),
                action: this._onCancel.bind(this),
                key: Clutter.KEY_Escape
            },
            {
                label: _('Apply'),
                action: this._onApply.bind(this)
            },
            {
                label: _('OK'),
                action: this._onOK.bind(this),
                key: Clutter.KEY_Return
            }
        ]);
    }

    _buildSettings() {
        this._addHeader(_('General'));
        
        this.enabledSwitch = this._addSwitch(
            _('Enable Centered Dock for this panel'),
            this.settings.enabled || false
        );
        
        this._addSeparator();
        
        this.heightOffsetSlider = this._addSlider(
            _('Height offset (negative = up, positive = down)'),
            this.settings.heightOffset || -8,
            -500,
            500,
            1
        );
        
        this.noWindowShiftSwitch = this._addSwitch(
            _("Don't shift windows (disable panel struts)"),
            this.settings.noWindowShift || false
        );
        
        this.animationTimeSlider = this._addSlider(
            _('Fade animation duration (ms)'),
            this.settings.animationTime || 500,
            0,
            1000,
            50
        );
        
        this._addHeader(_('Appearance'));
        
        this.transparencySlider = this._addSlider(
            _('Transparency (%)'),
            this.settings.transparency || 85,
            0,
            100,
            5
        );
        
        this.minWidthSlider = this._addSlider(
            _('Minimum dock width'),
            this.settings.minWidth || 50,
            50,
            2000,
            50
        );
        
        this.zoomEnabledSwitch = this._addSwitch(
            _('Enable zoom effect on hover'),
            this.settings.zoomEnabled || false
        );
        
        this.zoomFactorSlider = this._addSlider(
            _('Zoom scale factor'),
            this.settings.zoomFactor || 1.3,
            1.0,
            2.0,
            0.1
        );
        
        this._addHeader(_('Auto-hide Behavior'));
        
        let modeLabel = new St.Label({
            text: _('Choose one auto-hide mode (mutually exclusive):'),
            style: 'font-style: italic; padding: 5px 5px 10px 5px; color: #999999; font-size: 10pt;'
        });
        this.contentBox.add(modeLabel, {
            x_fill: true,
            y_fill: false
        });
        
        let hideOnFullscreen = this.settings.hideOnFullscreen || false;
        let autoHide = this.settings.autoHide || false;
        let showOnNoFocus = this.settings.showOnNoFocus || false;
        
        this.autoHideSwitch = this._addSwitch(
            _('Auto-hide dock when focusing apps'),
            autoHide && !hideOnFullscreen
        );
        
        this.showOnNoFocusSwitch = this._addSwitch(
            _('    ↳ Show dock when no window is focused'),
            showOnNoFocus && !hideOnFullscreen
        );
        
        this._addSeparator();
        
        this.hideOnFullscreenSwitch = this._addSwitch(
            _('Show dock unless window covers full screen'),
            hideOnFullscreen
        );
        
        let fullscreenDesc = new St.Label({
            text: _('(Dock visible unless a window covers the full screen)'),
            style: 'font-style: italic; padding: 0px 5px 8px 30px; color: #888888; font-size: 9pt;'
        });
        this.contentBox.add(fullscreenDesc, {
            x_fill: true,
            y_fill: false
        });
        
        this._addSeparator();
        
        let commonSettingsLabel = new St.Label({
            text: _('Auto-hide timing settings:'),
            style: 'font-weight: bold; padding: 10px 5px 5px 5px; font-size: 10pt; color: #4a90d9;'
        });
        this.contentBox.add(commonSettingsLabel, {
            x_fill: true,
            y_fill: false
        });
        
        this.hideDelaySlider = this._addSlider(
            _('Delay before auto-hiding (ms)'),
            this.settings.hideDelay || 2000,
            0,
            5000,
            100
        );
        
        this.hoverPixelsSlider = this._addSlider(
            _('Height of trigger zone to show panel (px)'),
            this.settings.hoverPixels || 8,
            1,
            100,
            1
        );
        
        this._addHeader(_('Auto-hide Indicator'));
        
        this.showIndicatorSwitch = this._addSwitch(
            _('Show indicator of dock location in trigger zone'),
            this.settings.showIndicator || false
        );
        
        this.indicatorColorButton = this._addColorButton(
            _('Indicator color'),
            this.settings.indicatorColor || 'rgba(30, 30, 30, 1.0)'
        );
        
        let self = this;
        
        this.hideOnFullscreenSwitch.connect('clicked', function() {
            if (self.hideOnFullscreenSwitch.checked) {
                self.autoHideSwitch.checked = false;
                self.autoHideSwitch.set_style('width: 50px; height: 30px; background-color: #666666; border-radius: 15px;');
                
                self.showOnNoFocusSwitch.checked = false;
                self.showOnNoFocusSwitch.set_style('width: 50px; height: 30px; background-color: #666666; border-radius: 15px;');
            }
        });
        
        this.showOnNoFocusSwitch.connect('clicked', function() {
            if (self.showOnNoFocusSwitch.checked) {
                self.autoHideSwitch.checked = true;
                self.autoHideSwitch.set_style('width: 50px; height: 30px; background-color: #4a90d9; border-radius: 15px;');
                
                self.hideOnFullscreenSwitch.checked = false;
                self.hideOnFullscreenSwitch.set_style('width: 50px; height: 30px; background-color: #666666; border-radius: 15px;');
            }
        });
        
        this.autoHideSwitch.connect('clicked', function() {
            if (self.autoHideSwitch.checked) {
                self.hideOnFullscreenSwitch.checked = false;
                self.hideOnFullscreenSwitch.set_style('width: 50px; height: 30px; background-color: #666666; border-radius: 15px;');
            } else {
                self.showOnNoFocusSwitch.checked = false;
                self.showOnNoFocusSwitch.set_style('width: 50px; height: 30px; background-color: #666666; border-radius: 15px;');
            }
        });
    }

    _addHeader(text) {
        let header = new St.Label({
            text: text,
            style: 'font-size: 12pt; font-weight: bold; padding-top: 15px; padding-bottom: 10px; color: #4a90d9;'
        });
        this.contentBox.add(header, {
            x_fill: true,
            x_align: St.Align.START,
            y_fill: false,
            y_align: St.Align.START
        });
    }
    
    _addSeparator() {
        let separator = new St.Widget({
            style: 'height: 1px; background-color: #333333;',
            height: 1
        });
        this.contentBox.add(separator, {
            x_fill: true,
            y_fill: false
        });
    }
    
    _addSwitch(labelText, initialValue) {
        let box = new St.BoxLayout({
            style: 'padding: 8px 5px;',
            vertical: false
        });
        
        let label = new St.Label({
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER
        });

        let labelBin = new St.Bin({
            child: label,
            x_align: St.Align.START,
            style: 'padding-right: 20px;'
        });

        let switchWidget = new St.Button({
            style: 'width: 50px; height: 30px; background-color: ' + (initialValue ? '#4a90d9' : '#666666') + '; border-radius: 15px;',
            toggle_mode: true,
            checked: initialValue
        });

        switchWidget.connect('clicked', function() {
            switchWidget.set_style('width: 50px; height: 30px; background-color: ' + (switchWidget.checked ? '#4a90d9' : '#666666') + '; border-radius: 15px;');
        });

        let switchBin = new St.Bin({
            child: switchWidget,
            x_align: St.Align.END,
            style: 'padding-right: 10px;'
        });

        box.add(labelBin, { expand: true });
        box.add(switchBin, { expand: false });
        
        this.contentBox.add(box, {
            x_fill: true,
            y_fill: false
        
        });
        return switchWidget;
    }
    
    _addSlider(labelText, initialValue, min, max, step) {
        let box = new St.BoxLayout({
            style: 'padding: 8px 20px 8px 5px;',
            vertical: true
        });
        
        let topBox = new St.BoxLayout({
            vertical: false
        });
        
        let label = new St.Label({
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER
        });
        
        let valueLabel = new St.Label({
            text: initialValue.toFixed(step < 1 ? 1 : 0),
            style: 'min-width: 50px; text-align: right;',
            y_align: Clutter.ActorAlign.CENTER
        });
        
        let valueBin = new St.Bin({
            child: valueLabel,
            x_align: St.Align.END,
            style: 'padding-right: 10px;'
        });
        
        topBox.add(label, { expand: true });
        topBox.add(valueBin, { expand: false });
        
        let sliderBox = new St.BoxLayout({
            style: 'padding-top: 5px;'
        });
        
        let slider = new St.DrawingArea({
            style: 'height: 20px;',
            reactive: true,
            height: 20
        });
        
        slider._min = min;
        slider._max = max;
        slider._step = step;
        slider._value = initialValue;
        slider._valueLabel = valueLabel;
        slider._dragging = false;
        
        slider.connect('repaint', () => {
            this._drawSlider(slider);
        });
        
        slider.connect('button-press-event', (actor, event) => {
            slider._dragging = true;
            this._updateSliderValue(slider, event);
            return Clutter.EVENT_STOP;
        });
        
        slider.connect('button-release-event', () => {
            slider._dragging = false;
            return Clutter.EVENT_STOP;
        });
        
        slider.connect('motion-event', (actor, event) => {
            if (slider._dragging) {
                this._updateSliderValue(slider, event);
            }
            return Clutter.EVENT_PROPAGATE;
        });
        
        slider.connect('scroll-event', (actor, event) => {
            let direction = event.get_scroll_direction();
            if (direction == Clutter.ScrollDirection.UP) {
                slider._value = Math.min(slider._max, slider._value + slider._step);
            } else if (direction == Clutter.ScrollDirection.DOWN) {
                slider._value = Math.max(slider._min, slider._value - slider._step);
            }
            slider._valueLabel.set_text(slider._value.toFixed(step < 1 ? 1 : 0));
            slider.queue_repaint();
            return Clutter.EVENT_STOP;
        });
        
        sliderBox.add(slider, { expand: true });
        
        box.add(topBox, { x_fill: true, y_fill: false });
        box.add(sliderBox, { x_fill: true, y_fill: false });
        
        this.contentBox.add(box, {
            x_fill: true,
            y_fill: false
        });
        
        return slider;
    }
    
    _drawSlider(slider) {
        let cr = slider.get_context();
        let [width, height] = slider.get_surface_size();
        let radius = height / 2;
        
        cr.setSourceRGBA(0.3, 0.3, 0.3, 1.0);
        cr.rectangle(radius, height / 2 - 2, width - 2 * radius, 4);
        cr.fill();
        
        let percent = (slider._value - slider._min) / (slider._max - slider._min);
        let fillWidth = (width - 2 * radius) * percent;
        cr.setSourceRGBA(0.3, 0.6, 0.9, 1.0);
        cr.rectangle(radius, height / 2 - 2, fillWidth, 4);
        cr.fill();
        
        let handleX = radius + fillWidth;
        cr.setSourceRGBA(0.9, 0.9, 0.9, 1.0);
        cr.arc(handleX, height / 2, radius - 2, 0, 2 * Math.PI);
        cr.fill();
        
        cr.$dispose();
    }
    
    _updateSliderValue(slider, event) {
        let [x, y] = event.get_coords();
        let [ok, lx, ly] = slider.transform_stage_point(x, y);
        
        if (!ok) return;
        
        let width = slider.width;
        let radius = slider.height / 2;
        let usableWidth = width - 2 * radius;
        let clickX = Math.max(0, Math.min(usableWidth, lx - radius));
        
        let percent = clickX / usableWidth;
        let rawValue = slider._min + (slider._max - slider._min) * percent;
        slider._value = Math.round(rawValue / slider._step) * slider._step;
        slider._value = Math.max(slider._min, Math.min(slider._max, slider._value));
        
        slider._valueLabel.set_text(slider._value.toFixed(slider._step < 1 ? 1 : 0));
        slider.queue_repaint();
    }

    _addColorButton(labelText, initialColor) {
        let box = new St.BoxLayout({
            style: 'padding: 8px 20px 8px 5px;',
            vertical: true
        });
        
        let topBox = new St.BoxLayout({
            vertical: false
        });
        
        let label = new St.Label({
            text: labelText,
            y_align: Clutter.ActorAlign.CENTER
        });
        
        topBox.add(label, { expand: true });
        
        let previewBox = new St.Bin({
            style: 'width: 40px; height: 40px; border: 2px solid #666; border-radius: 4px; background-color: ' + this._rgbaToHex(initialColor) + ';',
            x_align: St.Align.END
        });
        
        topBox.add(previewBox, { expand: false });
        
        box.add(topBox, { x_fill: true, y_fill: false });
        
        let hexBox = new St.BoxLayout({
            style: 'padding-top: 10px;',
            vertical: false
        });
        
        let hexLabel = new St.Label({
            text: _('Hex color:'),
            y_align: Clutter.ActorAlign.CENTER,
            style: 'padding-right: 10px;'
        });
        
        let hexEntry = new St.Entry({
            text: this._rgbaToHex(initialColor),
            style: 'width: 180px; background-color: #1a1a1a; border: 2px solid #4a90d9; border-radius: 4px; padding: 6px 10px; color: #ffffff; font-family: monospace;',
            hint_text: _('Type hex color')
        });
        
        let colorPicker = {
            selectedColor: initialColor,
            previewBox: previewBox,
            hexEntry: hexEntry,
            _hexToRgba: function(hex) {
                let r = parseInt(hex.substr(1, 2), 16);
                let g = parseInt(hex.substr(3, 2), 16);
                let b = parseInt(hex.substr(5, 2), 16);
                return 'rgba(' + r + ', ' + g + ', ' + b + ', 1.0)';
            }
        };
        
        hexEntry.clutter_text.connect('text-changed', function() {
            let hexText = hexEntry.get_text().trim();
            if (/^#[0-9A-Fa-f]{6}$/.test(hexText)) {
                colorPicker.selectedColor = colorPicker._hexToRgba(hexText);
                previewBox.set_style('width: 40px; height: 40px; border: 2px solid #666; border-radius: 4px; background-color: ' + hexText + ';');
            }
        });
        
        hexBox.add(hexLabel, { expand: false });
        hexBox.add(hexEntry, { expand: true });
        
        box.add(hexBox, { x_fill: true, y_fill: false });
        
        let colorGrid = new St.BoxLayout({
            style: 'padding-top: 10px; spacing: 5px;',
            vertical: true
        });
        
        let stockColors = [
            ['#000000', '#1a1a1a', '#333333', '#4d4d4d', '#666666'],
            ['#e74c3c', '#e67e22', '#f39c12', '#f1c40f', '#2ecc71'],
            ['#3498db', '#9b59b6', '#1abc9c', '#16a085', '#27ae60']
        ];
        
        stockColors.forEach(row => {
            let rowBox = new St.BoxLayout({
                style: 'spacing: 5px;'
            });
            
            row.forEach(color => {
                let colorBtn = new St.Button({
                    style: 'width: 80px; height: 40px; background-color: ' + color + '; border-radius: 4px; border: 2px solid #666;'
                });
                
                colorBtn.connect('clicked', function() {
                    colorPicker.selectedColor = colorPicker._hexToRgba(color);
                    previewBox.set_style('width: 40px; height: 40px; border: 2px solid #666; border-radius: 4px; background-color: ' + color + ';');
                    hexEntry.set_text(color);
                });
                
                rowBox.add(colorBtn, { expand: true });
            });
            
            colorGrid.add(rowBox, { x_fill: true, y_fill: false });
        });
        
        box.add(colorGrid, { x_fill: true, y_fill: false });
        
        this.contentBox.add(box, {
            x_fill: true,
            y_fill: false
        });
        
        return colorPicker;
    }

    _rgbaToHex(rgba) {
        let match = rgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (!match) return '#1e1e1e';
        
        let r = parseInt(match[1]).toString(16).padStart(2, '0');
        let g = parseInt(match[2]).toString(16).padStart(2, '0');
        let b = parseInt(match[3]).toString(16).padStart(2, '0');
        
        return '#' + r + g + b;
    }

    _gatherSettings() {
        return {
            enabled: this.enabledSwitch.checked,
            transparency: this.transparencySlider._value,
            heightOffset: this.heightOffsetSlider._value,
            autoHide: this.autoHideSwitch.checked,
            hoverPixels: this.hoverPixelsSlider._value,
            noWindowShift: this.noWindowShiftSwitch.checked,
            animationTime: this.animationTimeSlider._value,
            showOnNoFocus: this.showOnNoFocusSwitch.checked,
            zoomFactor: this.zoomFactorSlider._value,
            zoomEnabled: this.zoomEnabledSwitch.checked,
            indicatorColor: this.indicatorColorButton.selectedColor,
            showIndicator: this.showIndicatorSwitch.checked,
            hideDelay: this.hideDelaySlider._value,
            minWidth: this.minWidthSlider._value,
            hideOnFullscreen: this.hideOnFullscreenSwitch.checked
        };
    }
    
    _onCancel() {
        this.dialog.close();
    }
    
    _onApply() {
        let newSettings = this._gatherSettings();
        savePanelSettings(this.panelId, newSettings);
        
        cleanupAllPanels();
        Mainloop.timeout_add(100, function() {
            initializePanels();
            addPanelMenuItems();
            return false;
        });
    }
    
    _onOK() {
        this._onApply();
        this.dialog.close();
    }
    
    open() {
        this.dialog.open();
    }
}

function init(metadata) {
}

function enable() {
    try {
        globalSettings = new Settings.ExtensionSettings(this, "centered-cinnamon-dock@mostlynick3");
        
        isInEditMode = global.settings.get_boolean("panel-edit-mode");
    } catch(e) {
        return;
    }
    
    let showFirstRun = false;
    try {
        let allSettings = globalSettings.getValue("panel-settings");
        if (!allSettings.welcomeShown) {
            let hasEnabledPanels = false;
            for (let key in allSettings) {
                if (key !== 'welcomeShown' && allSettings[key].enabled) {
                    hasEnabledPanels = true;
                    break;
                }
            }
            showFirstRun = !hasEnabledPanels;
        }
    } catch(e) {
        showFirstRun = true;
    }
    
    editModeSignal = global.settings.connect("changed::panel-edit-mode", function() {
        let newEditMode = global.settings.get_boolean("panel-edit-mode");
        if (newEditMode !== isInEditMode) {
            isInEditMode = newEditMode;
            handleEditModeChange();
        }
    });
    
    displayStateSignal = Main.layoutManager.connect('monitors-changed', function() {
        if (isInEditMode) return;
        
        try {
            Main.panelManager.panels.forEach(panel => {
                if (!shouldApplyToPanel(panel)) return;
                if (!panel || !panel.actor) return;
                
                let state = panelStates[panel.panelId];
                if (state) {
                    state.isHidden = false;
                    state.isHiding = false;
                    state.isShowing = false;
                }
                panel.actor.show();
                panel.actor.opacity = 255;
                panel.actor.set_scale(1.0, 1.0);
            });
            
            disableAutoHide();
            
            Mainloop.timeout_add(200, function() {
                Main.panelManager.panels.forEach(panel => {
                    if (!shouldApplyToPanel(panel)) return;
                    if (!panel || !panel.actor) return;
                    
                    checkAndApplyStyle(panel, true);
                });
                toggleAutoHide();
                return false;
            });
        } catch(e) {}
    });
    
    panelAddedSignal = Main.panelManager.connect('panel-added', function(manager, panel) {
        try {
            addPanelMenuItem(panel);
            if (shouldApplyToPanel(panel)) {
                initPanel(panel);
            }
        } catch(e) {}
    });
    
    addPanelMenuItems();
    
    if (showFirstRun) {
        Mainloop.timeout_add(500, () => {
            new FirstRunDialog().open();
            return false;
        });
    }
    
    initializePanels();
}

function migrateSettings() {
    let version = globalSettings.getValue("schema-version");
    
    if (version < SCHEMA_VERSION) {
        try {
            let oldPanelMode = globalSettings.getValue("panel-mode-old");
            let oldEnabledPanels = globalSettings.getValue("enabled-panels-old");
            
            if (oldPanelMode && oldPanelMode !== "") {
                Main.panelManager.panels.forEach(panel => {
                    let panelId = getPanelIdentifier(panel);
                    let shouldEnable = false;
                    
                    if (oldPanelMode === "custom-selection") {
                        shouldEnable = oldEnabledPanels.includes(panelId);
                    } else {
                        let location = getPanelLocation(panel);
                        if (oldPanelMode === "main") {
                            shouldEnable = panel === Main.panel;
                        } else if (oldPanelMode === "bottom") {
                            shouldEnable = location === "bottom";
                        } else if (oldPanelMode === "top") {
                            shouldEnable = location === "top";
                        } else if (oldPanelMode === "both") {
                            shouldEnable = location === "bottom" || location === "top";
                        }
                    }
                    
                    if (shouldEnable) {
                        let panelSettings = getPanelSettings(panelId);
                        panelSettings.enabled = true;
                        savePanelSettings(panelId, panelSettings);
                    }
                });
                
                globalSettings.setValue("panel-mode-old", "");
                globalSettings.setValue("enabled-panels-old", "");
            }
        } catch(e) {
        }
        
        globalSettings.setValue("schema-version", SCHEMA_VERSION);
    }
}

function getPanelSettings(panelId) {
    try {
        let allSettings = globalSettings.getValue("panel-settings");
        
        if (allSettings[panelId]) {
            return allSettings[panelId];
        }
    } catch(e) {
    }
    
    return {
        enabled: false,
        transparency: 85,
        heightOffset: -8,
        autoHide: false,
        hoverPixels: 8,
        noWindowShift: true,
        animationTime: 500,
        showOnNoFocus: false,
        zoomFactor: 1.3,
        zoomEnabled: true,
        indicatorColor: "rgba(30, 30, 30, 1.0)",
        showIndicator: true,
        hideDelay: 2000,
        minWidth: 50,
        hideOnFullscreen: true
    };
}

function hasMaximizedOrFullscreenWindow(panel) {
    try {
        let monitor = Main.layoutManager.findMonitorForActor(panel.actor);
        if (!monitor) return false;
        
        let focusWindow = global.display.focus_window;
        
        if (!focusWindow || focusWindow.window_type !== Meta.WindowType.NORMAL) {
            return false;
        }
        
        if (focusWindow.minimized) return false;
        
        // liquid-glass patch: the focus can stay on a window of another workspace, or one that "show
        // desktop" put away; it does not cover the dock then
        if (!focusWindow.showing_on_its_workspace() ||
            !focusWindow.located_on_workspace(global.workspace_manager.get_active_workspace())) return false;
        
        let winMonitor = focusWindow.get_monitor();
        let monitorIndex = Main.layoutManager.monitors.indexOf(monitor);
        if (winMonitor !== monitorIndex) return false;
        
        if (focusWindow.is_fullscreen()) {
            return true;
        }
        
        if (focusWindow.maximized_horizontally && focusWindow.maximized_vertically) {
            return true;
        }
        
        return false;
    } catch(e) {
        return false;
    }
}

function savePanelSettings(panelId, settings) {
    try {
        let allSettings = globalSettings.getValue("panel-settings");
        // liquid-glass patch: keep keys this dialog does not know about (lgFloating, lgGap)
        allSettings[panelId] = Object.assign({}, allSettings[panelId], settings);
        globalSettings.setValue("panel-settings", allSettings);
    } catch(e) {
    }
}

function addPanelMenuItems() {
    try {
        Main.panelManager.panels.forEach(panel => {
            addPanelMenuItem(panel);
        });
    } catch(e) {}
}

function addPanelMenuItem(panel) {
    if (!panel._context_menu) return;
    
    let separator = new PopupMenu.PopupSeparatorMenuItem();
    panel._context_menu.addMenuItem(separator);
    
    let menuItem = new PopupMenu.PopupMenuItem(_("Centered Dock Settings"));
    menuItem.connect('activate', function() {
        openPanelSettingsDialog(panel);
    });
    panel._context_menu.addMenuItem(menuItem);
    
    if (!panelMenuItems[panel.panelId]) {
        panelMenuItems[panel.panelId] = [];
    }
    panelMenuItems[panel.panelId].push(separator);
    panelMenuItems[panel.panelId].push(menuItem);
}

function removePanelMenuItems() {
    for (let panelId in panelMenuItems) {
        let items = panelMenuItems[panelId];
        items.forEach(item => {
            try {
                item.destroy();
            } catch(e) {}
        });
    }
    panelMenuItems = {};
}

function openPanelSettingsDialog(panel) {
    try {
        let dialog = new PanelSettingsDialog(panel);
        dialog.open();
    } catch(e) {
        global.log("Error opening dialog: " + e);
        global.log(e.stack);
    }
}

function enterEditMode() {
    lgStopMotion();
    Main.panelManager.panels.forEach(panel => {
        if (!shouldApplyToPanel(panel)) return;
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state) return;
        
        try {
            state.savedOpacity = panel.actor.opacity;
            state.wasHidden = state.isHidden;
            
            Tweener.removeTweens(panel.actor);
            panel.actor.set_scale(1.0, 1.0);
            panel.actor.set_style('');
            panel.actor.y = state.originalY;
            panel.actor.x = state.originalX;
            panel.actor.opacity = 255;
            panel.actor.show();
            
            if (Main.layoutManager._chrome && Main.layoutManager._chrome.modifyActorParams) {
                Main.layoutManager._chrome.modifyActorParams(panel.actor, { affectsStruts: true });
            }
            
            cleanupAppletZoom(panel);
        } catch(e) {}
    });
}

function exitEditMode() {
    Main.panelManager.panels.forEach(panel => {
        if (!shouldApplyToPanel(panel)) return;
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state) return;
        
        try {
            state.originalY = lgRestY(panel);
            state.originalX = panel.actor.x;
        } catch(e) {}
    });
    
    Mainloop.timeout_add(150, function() {
        Main.panelManager.panels.forEach(panel => {
            if (!shouldApplyToPanel(panel)) return;
            if (!panel || !panel.actor) return;
            
            let state = panelStates[panel.panelId];
            if (!state) return;
            
            try {
                state.lastWidth = 0;
                state.lastHeight = 0;
                checkAndApplyStyle(panel, true);
                setupAppletZoom(panel);
                
                if (state.wasHidden && getPanelSetting(panel, "autoHide")) {
                    Mainloop.timeout_add(100, function() {
                        state.isHidden = false;
                        hidePanel(panel);
                        return false;
                    });
                }
            } catch(e) {}
        });
        return false;
    });
}

function initializePanels() {
    Main.panelManager.panels.forEach(panel => {
        if (!shouldApplyToPanel(panel)) return;
        if (!panel || !panel.actor) return;
        
        if (!panelStates[panel.panelId]) {
            initPanel(panel);
        }
        
        try {
            panel.actor.show();
            panel.actor.opacity = 255;
        } catch(e) {}
    });
    
    workspaceSignal = global.screen.connect('workspace-switched', lgWorkspaceSwitched);

    windowCreatedSignal = global.display.connect('window-created', function(display, win) {
        if (isInEditMode) return;
        
        try {
            let stateChangedId = win.connect('notify::fullscreen', function() {
                if (isInEditMode) return;
                
                Main.panelManager.panels.forEach(panel => {
                    if (!shouldApplyToPanel(panel)) return;
                    if (!panel || !panel.actor) return;
                    
                    let hideOnFullscreen = getPanelSetting(panel, "hideOnFullscreen");
                    if (!hideOnFullscreen) return;
                    
                    let state = panelStates[panel.panelId];
                    if (!state) return;
                    
                    Mainloop.timeout_add(50, function() {
                        let isFullscreen = hasMaximizedOrFullscreenWindow(panel);
                        
                        if (isFullscreen && !state.isHidden) {
                            hidePanel(panel);
                        } else if (!isFullscreen && state.isHidden) {
                            showPanel(panel);
                        }
                        return false;
                    });
                });
            });
            
            windowStateChangedSignals.push({ window: win, signalId: stateChangedId });
            
            win.connect('unmanaged', function() {
                if (isInEditMode) return;
                Main.panelManager.panels.forEach(panel => {
                    if (shouldApplyToPanel(panel) && panel && panel.actor) {
                        checkAndApplyStyle(panel, true);
                        
                        let hideOnFullscreen = getPanelSetting(panel, "hideOnFullscreen");
                        if (hideOnFullscreen) {
                            let state = panelStates[panel.panelId];
                            if (state && state.isHidden) {
                                Mainloop.timeout_add(100, function() {
                                    if (!hasMaximizedOrFullscreenWindow(panel)) {
                                        showPanel(panel);
                                    }
                                    return false;
                                });
                            }
                        }
                    }
                });
            });
            
            Main.panelManager.panels.forEach(panel => {
                if (shouldApplyToPanel(panel) && panel && panel.actor) {
                    checkAndApplyStyle(panel, true);
                }
            });
        } catch(e) {}
    });
    
    try {
        let workspace = global.screen.get_active_workspace();
        let windows = workspace.list_windows();
        windows.forEach(win => {
            try {
                let stateChangedId = win.connect('notify::fullscreen', function() {
                    if (isInEditMode) return;
                    
                    Main.panelManager.panels.forEach(panel => {
                        if (!shouldApplyToPanel(panel)) return;
                        if (!panel || !panel.actor) return;
                        
                        let hideOnFullscreen = getPanelSetting(panel, "hideOnFullscreen");
                        if (!hideOnFullscreen) return;
                        
                        let state = panelStates[panel.panelId];
                        if (!state) return;
                        
                        Mainloop.timeout_add(50, function() {
                            let isFullscreen = hasMaximizedOrFullscreenWindow(panel);
                            
                            if (isFullscreen && !state.isHidden) {
                                hidePanel(panel);
                            } else if (!isFullscreen && state.isHidden) {
                                showPanel(panel);
                            }
                            return false;
                        });
                    });
                });
                
                windowStateChangedSignals.push({ window: win, signalId: stateChangedId });
            } catch(e) {}
        });
    } catch(e) {}
    
    Mainloop.timeout_add(100, function() {
        if (!isInEditMode) {
            Main.panelManager.panels.forEach(panel => {
                if (!shouldApplyToPanel(panel)) return;
                if (!panel || !panel.actor) return;
                
                try {
                    checkAndApplyStyle(panel);
                    setupAppletZoom(panel);
                } catch(e) {}
            });
        }
        startSizeMonitoring();
        toggleAutoHide();
        return false;
    });
}

// liquid-glass patch: ask Cinnamon which edge the panel is on. Guessing it from panel.actor.y failed
// while the dock was mid-bounce: it became "unknown", lost its settings and was never hidden again.
function getPanelLocation(panel) {
    if (!panel || !panel.actor) return "unknown";
    let loc = imports.ui.panel.PanelLoc;
    let names = {[loc.top]: "top", [loc.bottom]: "bottom", [loc.left]: "left", [loc.right]: "right"};
    return names[panel.panelPosition] || "unknown";
}

function handleEditModeChange() {
    if (isInEditMode) {
        enterEditMode();
    } else {
        exitEditMode();
    }
}

function getPanelIdentifier(panel) {
    let monitor = Main.layoutManager.findMonitorForActor(panel.actor);
    let monitorIndex = monitor ? Main.layoutManager.monitors.indexOf(monitor) : 0;
    let location = getPanelLocation(panel);
    return `monitor${monitorIndex}_${location}`;
}

function shouldApplyToPanel(panel) {
    let panelId = getPanelIdentifier(panel);
    let settings = getPanelSettings(panelId);
    // liquid-glass patch: a floating top bar ("lgFloating") is placed and moved by Mac Dock FX
    return settings.enabled && !settings.lgFloating;
}

function getPanelSetting(panel, key) {
    let panelId = getPanelIdentifier(panel);
    let settings = getPanelSettings(panelId);
    return settings[key];
}

// liquid-glass patch: the panel's home y as Cinnamon places it (top: monitor top; bottom: monitor bottom - height).
// Used instead of reading panel.actor.y, which can be mid-slide while the dock rises or sinks.
function lgRestY(panel) {
    try {
        const PanelLoc = imports.ui.panel.PanelLoc;
        let m = panel.monitor;
        if (m && panel.panelPosition === PanelLoc.top) return m.y;
        if (m && panel.panelPosition === PanelLoc.bottom) return m.y + m.height - panel.actor.height;
    } catch (e) {}
    return panel.actor.y;
}

function initPanel(panel) {
    if (!panel || !panel.actor) return;
    
    panelStates[panel.panelId] = {
        originalY: lgRestY(panel),
        originalX: panel.actor.x,
        lastWidth: 0,
        lastHeight: 0,
        trackedMenus: [],
        isHidden: false,
        location: getPanelLocation(panel),
        savedOpacity: 255,
        wasHidden: false,
        styleSignal: null,
        showSignal: null,
        zoomEnterId: null,
        zoomLeaveId: null,
        indicator: null,
        hideDelayTimeout: null,
        animationTimer: null,
        isAnimating: false,
        allocateId: null,
        originalAllocate: null,
        allocationId: null,
        previousPadding: 20,
        isEnabled: true,
        marginAnimationTimer: null
    };
    
    let state = panelStates[panel.panelId];
    
    try {
        if (getPanelSetting(panel, "noWindowShift")) {
            Main.layoutManager._chrome.modifyActorParams(panel.actor, { affectsStruts: false });
        }
    } catch(e) {}
    
    state.allocationId = panel.actor.connect('notify::allocation', function() {
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state || !state.isEnabled) return;
        
        try {
            let heightOffset = getPanelSetting(panel, "heightOffset");
            if (state.location === "bottom" || state.location === "top") {
                // liquid-glass patch: the screen may have changed size since the panel was set up
                state.originalY = lgRestY(panel);
                let adjustedOffset = state.location === 'top' ? -heightOffset : heightOffset;
                let targetY = state.originalY + adjustedOffset;
                if (panel.actor.y !== targetY && !state.lgRising) { /* liquid-glass: not while the dock slides */
                    panel.actor.y = targetY;
                }
            } else {
                let adjustedOffset = state.location === 'left' ? -heightOffset : heightOffset;
                let targetX = state.originalX + adjustedOffset;
                if (panel.actor.x !== targetX) {
                    panel.actor.x = targetX;
                }
            }
        } catch(e) {}
    });
    
    state.styleSignal = panel.actor.connect('style-changed', function() {
        if (isInEditMode) return;
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state || !state.isEnabled || state.isAnimating) return;
        
        Mainloop.timeout_add(10, function() {
            if (!panel || !panel.actor) return false;
            
            let state = panelStates[panel.panelId];
            if (state && state.isEnabled) {
                applyStyle(panel);
            }
            return false;
        });
    });
    
    state.showSignal = panel.actor.connect('show', function() {
        if (isInEditMode) return;
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state || !state.isEnabled) return;
        
        if (state.isHidden && getPanelSetting(panel, "autoHide")) {
            panel.actor.hide();
            state.isHidden = false;
        }
    });
}

function cleanupAllPanels() {
    disableAutoHide();

    Main.panelManager.panels.forEach(panel => {
        let state = panelStates[panel.panelId];
        if (state) {
            state.isEnabled = false;
        }
    });

    if (displayStateSignal) {
        try {
            Main.layoutManager.disconnect(displayStateSignal);
        } catch(e) {}
        displayStateSignal = null;
    }

    if (sizeCheckTimeout) {
        Mainloop.source_remove(sizeCheckTimeout);
        sizeCheckTimeout = null;
    }
    
    if (workspaceSignal) {
        try {
            global.screen.disconnect(workspaceSignal);
        } catch(e) {}
        workspaceSignal = null;
    }
    
    if (actorAddedSignal) {
        try {
            global.stage.disconnect(actorAddedSignal);
        } catch(e) {}
        actorAddedSignal = null;
    }
    
    if (editModeSignal) {
        try {
            global.settings.disconnect(editModeSignal);
        } catch(e) {}
        editModeSignal = null;
    }
    
    if (windowCreatedSignal) {
        try {
            global.display.disconnect(windowCreatedSignal);
        } catch(e) {}
        windowCreatedSignal = null;
    }
    
    windowStateChangedSignals.forEach(item => {
        try {
            if (item.window && item.signalId) {
                item.window.disconnect(item.signalId);
            }
        } catch(e) {}
    });
    windowStateChangedSignals = [];
    
    if (panelAddedSignal) {
        try {
            Main.panelManager.disconnect(panelAddedSignal);
        } catch(e) {}
        panelAddedSignal = null;
    }
    
    Main.panelManager.panels.forEach(panel => {
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        
        Tweener.removeTweens(panel.actor);
        
        if (state) {
            destroyIndicator(panel);
            
            if (state.hideDelayTimeout) {
                Mainloop.source_remove(state.hideDelayTimeout);
                state.hideDelayTimeout = null;
            }
            
            if (state.animationTimer) {
                Mainloop.source_remove(state.animationTimer);
                state.animationTimer = null;
            }
            
            if (state.marginAnimationTimer) {
                Mainloop.source_remove(state.marginAnimationTimer);
                state.marginAnimationTimer = null;
            }
            
            if (state.styleSignal) {
                try {
                    panel.actor.disconnect(state.styleSignal);
                } catch(e) {}
                state.styleSignal = null;
            }

            if (state.showSignal) {
                try {
                    panel.actor.disconnect(state.showSignal);
                } catch(e) {}
                state.showSignal = null;
            }
            
            if (state.allocateId) {
                try {
                    panel.actor.disconnect(state.allocateId);
                } catch(e) {}
                state.allocateId = null;
            }
            
            if (state.allocationId) {
                try {
                    panel.actor.disconnect(state.allocationId);
                } catch(e) {}
                state.allocationId = null;
            }
            
            cleanupAppletZoom(panel);
            
            try {
                panel.actor.y = state.originalY;
                panel.actor.x = state.originalX;
            } catch(e) {}
        }
        
        try {
            panel.actor.set_scale(1.0, 1.0);
            panel.actor.set_style('');
            panel.actor.opacity = 255;
            panel.actor.show();
            
            if (Main.layoutManager._chrome && Main.layoutManager._chrome.modifyActorParams) {
                Main.layoutManager._chrome.modifyActorParams(panel.actor, { affectsStruts: true });
            }
        } catch(e) {}
    });
    
    removePanelMenuItems();
    
    panelStates = {};
}

function setupAppletZoom(panel) {
    if (isInEditMode) return;
    if (!panel || !panel.actor) return;
    
    let state = panelStates[panel.panelId];
    if (!state) return;
    
    cleanupAppletZoom(panel);
    
    if (!getPanelSetting(panel, "zoomEnabled")) return;
    
    try {
        state.zoomEnterId = panel.actor.connect('enter-event', function(actor, event) {
            let target = event.get_source();
            if (target && target !== panel.actor && !isLayoutContainer(target)) {
                zoomApplet(panel, target, true);
            }
        });
        
        state.zoomLeaveId = panel.actor.connect('leave-event', function(actor, event) {
            let target = event.get_source();
            if (target && target !== panel.actor) {
                zoomApplet(panel, target, false);
            }
        });
    } catch(e) {
        cleanupAppletZoom(panel);
    }
}

function isLayoutContainer(actor) {
    let actorType = actor.toString();
    
    if (actorType.includes('StBoxLayout') || 
        actorType.includes('St.BoxLayout') ||
        actorType.includes('StBin') ||
        actorType.includes('ClutterActor') ||
        actorType.includes('St.Bin')) {
        return true;
    }
    
    return false;
}

function cleanupAppletZoom(panel) {
    if (!panel || !panel.actor) return;
    
    let state = panelStates[panel.panelId];
    if (!state) return;
    
    if (typeof state.zoomEnterId === 'number') {
        try {
            panel.actor.disconnect(state.zoomEnterId);
        } catch(e) {}
        state.zoomEnterId = null;
    }
    
    if (typeof state.zoomLeaveId === 'number') {
        try {
            panel.actor.disconnect(state.zoomLeaveId);
        } catch(e) {}
        state.zoomLeaveId = null;
    }
}

function zoomApplet(panel, actor, zoomIn) {
    if (isInEditMode) return;
    if (!actor) return;
    
    try {
        Tweener.removeTweens(actor);
        
        actor.set_pivot_point(0.5, 0.5);
        
        let zoomFactor = getPanelSetting(panel, "zoomFactor") || 1.3;
        let targetScale = zoomIn ? zoomFactor : 1.0;
        
        Tweener.addTween(actor, {
            scale_x: targetScale,
            scale_y: targetScale,
            time: 0.15,
            transition: 'easeOutQuad'
        });
    } catch(e) {}
}

function resetAllAppletZoom(panel) {
    if (!panel) return;
    if (!panel._leftBox || !panel._centerBox || !panel._rightBox) return;
    
    let boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
    
    boxes.forEach(box => {
        try {
            let children = box.get_children();
            children.forEach(child => {
                try {
                    Tweener.removeTweens(child);
                    child.set_pivot_point(0.5, 0.5);
                    child.set_scale(1.0, 1.0);
                } catch(e) {}
            });
        } catch(e) {}
    });
}

function applyZoomToActor(actor, scale) {
    if (!actor) return;
    
    try {
        Tweener.removeTweens(actor);
        
        actor.set_pivot_point(0.5, 0.5);
        
        Tweener.addTween(actor, {
            scale_x: scale,
            scale_y: scale,
            time: 0.1,
            transition: 'easeOutQuad'
        });
    } catch(e) {}
}

function cleanupTrackedMenus(panel) {
    if (!panel) return;
    
    let state = panelStates[panel.panelId];
    if (!state) return;
    
    try {
        state.trackedMenus = state.trackedMenus.filter(menu => {
            try {
                return menu && !menu.is_finalized();
            } catch(e) {
                return false;
            }
        });
    } catch(e) {
        state.trackedMenus = [];
    }
}

function hasActiveMenus(panel) {
    if (!panel) return false;
    
    let state = panelStates[panel.panelId];
    if (!state) return false;
    
    cleanupTrackedMenus(panel);
    
    for (let i = 0; i < state.trackedMenus.length; i++) {
        let menu = state.trackedMenus[i];
        try {
            if (menu.visible) {
                return true;
            }
        } catch(e) {
            continue;
        }
    }
    
    if (panel._menus) {
        try {
            for (let i = 0; i < panel._menus._menus.length; i++) {
                let menu = panel._menus._menus[i];
                if (menu.menu && menu.menu.isOpen) {
                    return true;
                }
            }
        } catch(e) {}
    }
    
    if (panel._leftBox && panel._centerBox && panel._rightBox) {
        try {
            let boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
            for (let box of boxes) {
                let children = box.get_children();
                for (let child of children) {
                    if (child._applet && child._applet.menu && child._applet.menu.isOpen) {
                        return true;
                    }
                    if (child._delegate && child._delegate.menu && child._delegate.menu.isOpen) {
                        return true;
                    }
                }
            }
        } catch(e) {}
    }
    
    return false;
}

function isMouseOverDockOrMenus(panel) {
    if (!panel || !panel.actor) return false;
    
    let [x, y, mods] = global.get_pointer();
    let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
    
    if (!actor) {
        return false;
    }
    
    while (actor) {
        if (actor === panel.actor) {
            return true;
        }
        
        if (actor._delegate && actor._delegate._applet && 
            panel.actor.contains(actor._delegate._applet.actor)) {
            return true;
        }
        
        if (actor.has_style_class_name && 
            (actor.has_style_class_name('popup-menu') || 
             actor.has_style_class_name('menu') ||
             actor.has_style_class_name('popup-menu-content') ||
             actor.has_style_class_name('popup-menu-item') ||
             actor.has_style_class_name('item-box'))) {

            let parent = actor;
            while (parent) {
                if (parent._delegate && parent._delegate.sourceActor) {
                    let sourceActor = parent._delegate.sourceActor;
                    while (sourceActor) {
                        try {
                            if (panel.actor.contains(sourceActor)) {
                                return true;
                            }
                        } catch(e) {
                            return false;
                        }
                        sourceActor = sourceActor.get_parent();
                    }
                    return false;
                }
                parent = parent.get_parent();
            }
            return false;
        }
        
        actor = actor.get_parent();
    }
    
    return false;
}

function isMouseInTriggerZone(panel, x, y) {
    if (!panel || !panel.actor) return false;
    
    let state = panelStates[panel.panelId];
    if (!state) return false;
    
    let monitor = getMonitorGeometry(panel);
    let hoverPixels = getPanelSetting(panel, "hoverPixels");
    let minPanelWidth = getPanelSetting(panel, "minWidth") || 0;
    
    if (state.location === "bottom" || state.location === "top") {
        let maxAllowedWidth = monitor.width - 40;
        let triggerWidth = Math.max(state.lastWidth || 200, minPanelWidth);
        triggerWidth = Math.min(triggerWidth, maxAllowedWidth);
        let panelLeft = monitor.x + (monitor.width - triggerWidth) / 2;
        let panelRight = panelLeft + triggerWidth;
        
        if (x < panelLeft || x > panelRight) {
            return false;
        }
        
        if (state.location === "bottom") {
            // liquid-glass patch: while the dock is up, the float under it belongs to it
            let reach = state.isHidden ? hoverPixels : Math.max(hoverPixels, -getPanelSetting(panel, "heightOffset") || 0);
            return y >= monitor.y + monitor.height - reach &&
                   y <= monitor.y + monitor.height;
        } else if (state.location === "top") {
            return y >= monitor.y && 
                   y <= monitor.y + hoverPixels;
        }
    } else if (state.location === "left" || state.location === "right") {
        let usableHeight = monitor.height;
        Main.panelManager.panels.forEach(otherPanel => {
            if (otherPanel === panel) return;
            if (!otherPanel || !otherPanel.actor) return;
            
            let otherLocation = getPanelLocation(otherPanel);
            let otherMonitor = Main.layoutManager.findMonitorForActor(otherPanel.actor);
            let thisMonitor = Main.layoutManager.findMonitorForActor(panel.actor);
            if (!otherMonitor || !thisMonitor || otherMonitor !== thisMonitor) return;
            
            if (otherLocation === "top") {
                usableHeight -= otherPanel.actor.height;
            } else if (otherLocation === "bottom") {
                usableHeight -= otherPanel.actor.height;
            }
        });
        
        let minPanelHeight = minPanelWidth;
        let actualHeight = state.lastHeight || 200;
        let triggerHeight = Math.max(actualHeight, minPanelHeight);
        let maxAllowedHeight = usableHeight - 40;
        triggerHeight = Math.min(triggerHeight, maxAllowedHeight);
        triggerHeight = Math.max(triggerHeight, 50);
        
        let panelTop = monitor.y + (monitor.height - triggerHeight) / 2;
        let panelBottom = panelTop + triggerHeight;
        
        if (y < panelTop || y > panelBottom) {
            return false;
        }
        
        if (state.location === "left") {
            return x >= monitor.x && 
                   x <= monitor.x + hoverPixels;
        } else if (state.location === "right") {
            return x >= monitor.x + monitor.width - hoverPixels && 
                   x <= monitor.x + monitor.width;
        }
    }
    
    return false;
}

function toggleAutoHide() {
    disableAutoHide();
    
    let anyAutoHide = false;
    Main.panelManager.panels.forEach(panel => {
        if (shouldApplyToPanel(panel)) {
            let autoHide = getPanelSetting(panel, "autoHide");
            let hideOnFullscreen = getPanelSetting(panel, "hideOnFullscreen");
            if (autoHide || hideOnFullscreen) {
                anyAutoHide = true;
            }
        }
    });
    
    if (anyAutoHide) {
        enableAutoHide();
    }
}


function getMonitorGeometry(panel) {
    let panelMonitor = Main.layoutManager.findMonitorForActor(panel.actor);
    if (panelMonitor) {
        return {
            x: panelMonitor.x,
            y: panelMonitor.y,
            width: panelMonitor.width,
            height: panelMonitor.height
        };
    }
    return {
        x: 0,
        y: 0,
        width: global.screen_width,
        height: global.screen_height
    };
}

function getUsableHeight(panel) {
    let monitor = getMonitorGeometry(panel);
    let usableHeight = monitor.height;
    let usableTopOffset = 0;
    
    Main.panelManager.panels.forEach(otherPanel => {
        if (otherPanel === panel) return;
        if (!otherPanel || !otherPanel.actor) return;
        
        let otherLocation = getPanelLocation(otherPanel);
        let otherMonitor = Main.layoutManager.findMonitorForActor(otherPanel.actor);
        let thisMonitor = Main.layoutManager.findMonitorForActor(panel.actor);
        if (!otherMonitor || !thisMonitor || otherMonitor !== thisMonitor) return;
        
        if (otherLocation === "top") {
            usableTopOffset = otherPanel.actor.height;
            usableHeight -= otherPanel.actor.height;
        } else if (otherLocation === "bottom") {
            usableHeight -= otherPanel.actor.height;
        }
    });
    
    return { usableHeight: usableHeight, usableTopOffset: usableTopOffset };
}

function enableAutoHide(indicatorStatus) {
    disableAutoHide(indicatorStatus);
    
    Main.panelManager.panels.forEach(panel => {
        if (!shouldApplyToPanel(panel)) return;
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state) return;
        
        state.hideDelayTimeout = null;
        state.isEnabled = true;
    });
    
    lgConnectWake();
    lgWake();
}

function lgWatchTick() {
        if (isInEditMode) return true;
        
        let hasActivePanels = false;
        Main.panelManager.panels.forEach(panel => {
            let state = panelStates[panel.panelId];
            if (state && state.isEnabled) {
                hasActivePanels = true;
            }
        });
        
        if (!hasActivePanels) {
            pointerWatcher = null;
            return false;
        }
        
        let [x, y, mods] = global.get_pointer();
        
        Main.panelManager.panels.forEach(panel => {
            if (!shouldApplyToPanel(panel)) return;
            
            let autoHide = getPanelSetting(panel, "autoHide");
            let hideOnFullscreen = getPanelSetting(panel, "hideOnFullscreen");
            
            if (!autoHide && !hideOnFullscreen) return;
            if (!panel || !panel.actor) return;
            
            let state = panelStates[panel.panelId];
            if (!state || !state.isEnabled) return;
            
            try {
                if (state.isHidden && !state.isShowing && !state.isHiding) {
                    if (!panel._leftBox || !panel._centerBox || !panel._rightBox) return;
                    
                    if (!panel.actor.visible) {
                        panel.actor.show();
                    }
                    if (panel.actor.opacity !== 0) {
                        panel.actor.opacity = 0;
                    }
                    
                    if (state.location === "bottom" || state.location === "top") {
                        let [minWidth, leftWidth] = panel._leftBox.get_preferred_width(-1);
                        let [minWidth2, centerWidth] = panel._centerBox.get_preferred_width(-1);
                        let [minWidth3, rightWidth] = panel._rightBox.get_preferred_width(-1);
                        let contentWidth = leftWidth + centerWidth + rightWidth;
                        let panelPadding = 20;
                        let newWidth = Math.max(contentWidth + (panelPadding * 2), 50);
                        
                        if (newWidth !== state.lastWidth) {
                            state.lastWidth = newWidth;
                            if (state.indicator && getPanelSetting(panel, "showIndicator")) {
                                updateIndicator(panel);
                            }
                        }
                    } else if (state.location === "left" || state.location === "right") {
                        let [minHeight, leftHeight] = panel._leftBox.get_preferred_height(-1);
                        let [minHeight2, centerHeight] = panel._centerBox.get_preferred_height(-1);
                        let [minHeight3, rightHeight] = panel._rightBox.get_preferred_height(-1);
                        let contentHeight = Math.max(leftHeight, centerHeight, rightHeight);
                        let panelPadding = 20;
                        let newHeight = Math.max(contentHeight + (panelPadding * 2), 40);
                        
                        if (newHeight !== state.lastHeight) {
                            state.lastHeight = newHeight;
                            if (state.indicator && getPanelSetting(panel, "showIndicator")) {
                                updateIndicator(panel);
                            }
                        }
                    }
                    
                    if (getPanelSetting(panel, "showIndicator") && !state.indicator) {
                        createIndicator(panel);
                    }
                }
                
                let menusActive = hasActiveMenus(panel);
                let mouseOverTriggerZone = isMouseInTriggerZone(panel, x, y);
                let shouldShow = false;
                
                if (hideOnFullscreen) {
                    let isFullscreen = hasMaximizedOrFullscreenWindow(panel);
                    
                    if (isFullscreen) {
                        // liquid-glass patch: no reveal over a real fullscreen window or while the gaming profile is on
                        shouldShow = menusActive || (mouseOverTriggerZone && !liquidGlassGameGuard());
                    } else {
                        shouldShow = true;
                    }
                } else if (autoHide) {
                    let focusWindow = global.display.focus_window;
                    let hasNormalWindow = focusWindow && focusWindow.window_type === Meta.WindowType.NORMAL;
                    let showOnNoFocus = getPanelSetting(panel, "showOnNoFocus");
                    let shouldShowOnNoFocus = !hasNormalWindow && showOnNoFocus;
                    
                    shouldShow = menusActive || mouseOverTriggerZone || shouldShowOnNoFocus;
                }
                
                if (!state.isHidden) {
                    let mouseOverDockOrMenus = isMouseOverDockOrMenus(panel);
                    shouldShow = shouldShow || mouseOverDockOrMenus;
                } else if (state.isHiding) {
                    if (isMouseOverDockOrMenus(panel)) {
                        shouldShow = true;
                    }
                }
                
                // liquid-glass patch: a sinking dock turns round when the pointer comes back (not in a game,
                // where a dock sinking past a resting pointer would come up again and again)
                if (shouldShow && (state.isHidden || (state.isHiding && !liquidGlassGameGuard()))) {
                    if (state.hideDelayTimeout) {
                        Mainloop.source_remove(state.hideDelayTimeout);
                        state.hideDelayTimeout = null;
                    }
                    showPanel(panel);
                } else if (!shouldShow && !state.isHidden) {
                    if (!state.hideDelayTimeout) {
                        let hideDelay = getPanelSetting(panel, "hideDelay");
                        state.hideDelayTimeout = Mainloop.timeout_add(hideDelay, function() {
                            let state = panelStates[panel.panelId];
                            if (state && state.isEnabled) {
                                hidePanel(panel);
                            }
                            state.hideDelayTimeout = null;
                            return false;
                        });
                    }
                } else if (shouldShow && !state.isHidden && state.hideDelayTimeout) {
                    Mainloop.source_remove(state.hideDelayTimeout);
                    state.hideDelayTimeout = null;
                }
            } catch(e) {}
        });
        
        if (lgStillWatching()) return true;
        pointerWatcher = null;
        return false;
}

function createIndicator(panel) {
    if (!panel || !panel.actor) return;
    
    let state = panelStates[panel.panelId];
    if (!state) return;
    
    if (state.indicator) {
        destroyIndicator(panel);
    }
    
    let monitor = getMonitorGeometry(panel);
    let hoverPixels = getPanelSetting(panel, "hoverPixels");
    let transparency = getPanelSetting(panel, "transparency") / 100.0;
    let indicatorColor = getPanelSetting(panel, "indicatorColor");
    
    let indicator = new St.BoxLayout({
        style_class: 'dock-indicator',
        reactive: false
    });
    
    let indicatorWidth, indicatorHeight, indicatorX, indicatorY;
    
    try {
        if (state.location === "bottom" || state.location === "top") {
            let minPanelWidth = getPanelSetting(panel, "minWidth") || 0;
            let maxAllowedWidth = monitor.width - 40;
            let effectiveWidth = Math.max(state.lastWidth || 200, minPanelWidth);
            effectiveWidth = Math.min(effectiveWidth, maxAllowedWidth);
            indicatorWidth = effectiveWidth;
            indicatorHeight = hoverPixels;
            indicatorX = monitor.x + (monitor.width - indicatorWidth) / 2;
            
            if (state.location === "bottom") {
                indicatorY = monitor.y + monitor.height - hoverPixels;
            } else {
                indicatorY = monitor.y;
            }
        } else if (state.location === "left" || state.location === "right") {
            indicatorWidth = hoverPixels;
            
            let { usableHeight, usableTopOffset } = getUsableHeight(panel);
            
            let minPanelHeight = getPanelSetting(panel, "minWidth") || 0;
            let actualHeight = state.lastHeight || 200;
            let effectiveHeight = Math.max(actualHeight, minPanelHeight);
            let maxAllowedHeight = usableHeight - 40;
            effectiveHeight = Math.min(effectiveHeight, maxAllowedHeight);
            effectiveHeight = Math.max(effectiveHeight, 50);
            indicatorHeight = effectiveHeight;
            indicatorY = monitor.y + usableTopOffset + (usableHeight - indicatorHeight) / 2;
            
            if (state.location === "left") {
                indicatorX = state.originalX;
            } else {
                indicatorX = state.originalX + panel.actor.width - hoverPixels;
            }
        }
        
        indicator.set_position(indicatorX, indicatorY);
        indicator.set_size(indicatorWidth, indicatorHeight);
        
        let colorWithTransparency = indicatorColor.replace(/[\d.]+\)$/, transparency + ')');
        
        indicator.set_style(
            'background-color: ' + colorWithTransparency + ';' +
            'border-radius: 12px;'
        );
        
        Main.layoutManager.addChrome(indicator, {
            affectsStruts: false,
            affectsInputRegion: false
        });
        
        state.indicator = indicator;
        state.indicatorOriginalX = indicatorX;
        state.indicatorOriginalY = indicatorY;
    } catch(e) {
        if (indicator) {
            try {
                indicator.destroy();
            } catch(e2) {}
        }
    }
}

function updateIndicator(panel) {
    if (!panel || !panel.actor) return;
    
    let state = panelStates[panel.panelId];
    if (!state || !state.indicator) return;
    
    try {
        let monitor = getMonitorGeometry(panel);
        let hoverPixels = getPanelSetting(panel, "hoverPixels");
        let transparency = getPanelSetting(panel, "transparency") / 100.0;
        let indicatorColor = getPanelSetting(panel, "indicatorColor");
        
        let indicatorWidth, indicatorHeight, indicatorX, indicatorY;
        
        if (state.location === "bottom" || state.location === "top") {
            let minPanelWidth = getPanelSetting(panel, "minWidth") || 0;
            let maxAllowedWidth = monitor.width - 40;
            let effectiveWidth = Math.max(state.lastWidth || 200, minPanelWidth);
            effectiveWidth = Math.min(effectiveWidth, maxAllowedWidth);
            indicatorWidth = effectiveWidth;
            indicatorHeight = hoverPixels;
            indicatorX = monitor.x + (monitor.width - indicatorWidth) / 2;
            
            if (state.location === "bottom") {
                indicatorY = monitor.y + monitor.height - hoverPixels;
            } else {
                indicatorY = monitor.y;
            }
            
            state.indicator.set_position(indicatorX, indicatorY);
            
            Tweener.removeTweens(state.indicator);
            
            Tweener.addTween(state.indicator, {
                width: indicatorWidth,
                time: 0.2,
                transition: 'easeOutQuad',
                onUpdate: function() {
                    if (!state || !state.indicator) return;
                    try {
                        let currentWidth = state.indicator.width;
                        let newX = monitor.x + (monitor.width - currentWidth) / 2;
                        state.indicator.x = newX;
                    } catch(e) {}
                }
            });
        } else if (state.location === "left" || state.location === "right") {
            indicatorWidth = hoverPixels;
            
            let { usableHeight, usableTopOffset } = getUsableHeight(panel);
            
            let minPanelHeight = getPanelSetting(panel, "minWidth") || 0;
            let actualHeight = state.lastHeight || 200;
            let effectiveHeight = Math.max(actualHeight, minPanelHeight);
            let maxAllowedHeight = usableHeight - 40;
            effectiveHeight = Math.min(effectiveHeight, maxAllowedHeight);
            effectiveHeight = Math.max(effectiveHeight, 50);
            indicatorHeight = effectiveHeight;
            indicatorY = monitor.y + usableTopOffset + (usableHeight - indicatorHeight) / 2;
            
            if (state.location === "left") {
                indicatorX = state.originalX;
            } else {
                indicatorX = state.originalX + panel.actor.width - hoverPixels;
            }
            
            state.indicator.set_position(indicatorX, indicatorY);
            
            Tweener.removeTweens(state.indicator);
            
            Tweener.addTween(state.indicator, {
                height: indicatorHeight,
                time: 0.2,
                transition: 'easeOutQuad',
                onUpdate: function() {
                    if (!state || !state.indicator) return;
                    try {
                        let currentHeight = state.indicator.height;
                        let newY = monitor.y + usableTopOffset + (usableHeight - currentHeight) / 2;
                        state.indicator.y = newY;
                    } catch(e) {}
                }
            });
        }
        
        let colorWithTransparency = indicatorColor.replace(/[\d.]+\)$/, transparency + ')');
        
        state.indicator.set_style(
            'background-color: ' + colorWithTransparency + ';' +
            'border-radius: 12px;'
        );
        
        state.indicatorOriginalX = indicatorX;
        state.indicatorOriginalY = indicatorY;
    } catch(e) {}
}

function destroyIndicator(panel) {
    let state = panelStates[panel.panelId];
    if (!state || !state.indicator) return;
    
    try {
        Tweener.removeTweens(state.indicator);
        Main.layoutManager.removeChrome(state.indicator);
        state.indicator.destroy();
    } catch(e) {}
    
    state.indicator = null;
}

// liquid-glass patch: show and hide run on one timeline of our own, which exists only while something
// moves. Clutter's ease() counts wall time, so one late frame (the glass being built) made the dock skip
// part of its rise. Here time is summed from delivered frames, at most 1/30 s each.
let lgMoves = [];
let lgClock = null;

// the curves of Clutter's ease modes of the same names
function lgOutCubic(p) { return 1 - Math.pow(1 - p, 3); }
function lgInCubic(p) { return p * p * p; }
function lgInQuad(p) { return p * p; }
function lgOutBack(p) { let q = p - 1; return q * q * (2.70158 * q + 1.70158) + 1; }

// Like actor.ease(): done(finished) is called once, finished false when the move is replaced or stopped.
// The property 'scale' moves both axes.
function lgEase(actor, property, value, duration, done, curve = lgOutCubic) {
    lgStopEase(actor, property, true);
    actor.remove_transition(property);
    let settings = St.Settings.get();   // what ease() did: no motion with effects off, slower when asked
    duration = settings.animations_enabled ? duration * settings.slow_down_factor : 0;
    let move = {actor, property, from: property === 'scale' ? actor.scale_x : actor[property],
                to: value, time: 0, duration, curve, done};
    if (!(duration > 0)) {
        lgPlace(move, value);
        if (done) done(true);
        return;
    }
    move.goneId = actor.connect('destroy', () => lgStopEase(actor));
    lgMoves.push(move);
    lgStartClock();
}

function lgPlace(move, value) {
    if (move.property === 'scale') move.actor.set_scale(value, value);
    else if (move.property === 'opacity') move.actor.opacity = Math.trunc(value + 1e-9);
    else move.actor[move.property] = value;
}

function lgDrop(move, finished) {
    let i = lgMoves.indexOf(move);
    if (i < 0) return;
    lgMoves.splice(i, 1);
    move.actor.disconnect(move.goneId);
    if (move.done) move.done(finished);
}

// without a property: every move of that actor. keepClock: a new move follows at once
function lgStopEase(actor, property, keepClock) {
    for (let move of lgMoves.filter(m => m.actor === actor && (!property || m.property === property)))
        lgDrop(move, false);
    if (!keepClock && !lgMoves.length) lgStopClock();
}

function lgMoving(actor, property) {
    return lgMoves.some(m => m.actor === actor && m.property === property);
}

function lgStartClock() {
    if (lgClock) return;
    let timeline = new Clutter.Timeline({duration: 1000, repeat_count: -1});
    lgClock = {timeline, last: 0, id: timeline.connect('new-frame', lgFrame)};
    Meta.disable_unredirect_for_display(global.display);   // as ease() did while it ran
    timeline.start();
}

function lgStopClock() {
    if (!lgClock) return;
    lgClock.timeline.disconnect(lgClock.id);
    lgClock.timeline.stop();
    lgClock = null;
    Meta.enable_unredirect_for_display(global.display);
}

function lgFrame() {
    if (!lgClock) return;
    let now = GLib.get_monotonic_time();
    let dt = lgClock.last ? Math.min((now - lgClock.last) / 1000, 1000 / 30) : 1000 / 60;   // ms
    lgClock.last = now;
    let finished = [];
    for (let move of lgMoves.slice()) {
        if (!lgMoves.includes(move)) continue;   // stopped by a handler of an earlier one
        move.time += dt;
        let p = Math.min(1, move.time / move.duration);
        try {
            lgPlace(move, p < 1 ? move.from + (move.to - move.from) * move.curve(p) : move.to);
        } catch (e) {
            global.logError('liquid-glass dock motion: ' + e);
            p = 1;
        }
        if (p >= 1) finished.push(move);
    }
    // after every value of this frame is in place, as a callback may hide the dock or turn it round
    for (let move of finished) {
        try { lgDrop(move, true); } catch (e) { global.logError('liquid-glass dock motion: ' + e); }
    }
    if (!lgMoves.length) lgStopClock();
}

// Disabling, edit mode and a new screen layout: end all motion and leave the dock at rest, shown.
// Opacity is left to the callers, which all set it.
function lgStopMotion() {
    for (let move of lgMoves.slice()) lgDrop(move, false);
    lgStopClock();
    Main.panelManager.panels.forEach(panel => {
        let state = panel && panelStates[panel.panelId];
        if (!state || !panel.actor) return;
        state.isShowing = false;
        state.isHiding = false;
        state.lgRising = false;
        if (panel.panelPosition !== imports.ui.panel.PanelLoc.bottom) return;
        try {
            panel.actor.y = lgRestY(panel) + (getPanelSetting(panel, "heightOffset") || 0);
            [panel._leftBox, panel._centerBox, panel._rightBox].forEach(box => { if (box) box.set_scale(1.0, 1.0); });
            // a hidden dock keeps its line: nothing would bring it back before the next rise and sink
            if (state.indicator && !state.isHidden) state.indicator.opacity = 0;
        } catch (e) { global.logError('liquid-glass dock stop: ' + e); }
    });
}

function lgIndicator(panel, state, showingDock) {
    if (!state.indicator) return;
    let horizontal = state.location === "bottom" || state.location === "top";
    let heightOffset = getPanelSetting(panel, "heightOffset");
    let sign = (state.location === "top" || state.location === "left") ? -1 : 1;
    let axis = horizontal ? 'y' : 'x';
    let centre = horizontal ? state.originalY + panel.actor.height / 2 + sign * heightOffset
                            : state.originalX + panel.actor.width / 2 + sign * heightOffset;
    let rest = horizontal ? state.indicatorOriginalY : state.indicatorOriginalX;
    let duration = getPanelSetting(panel, "animationTime");
    if (!showingDock) {
        state.indicator.opacity = 0;
        state.indicator[axis] = centre;
    }
    lgEase(state.indicator, 'opacity', showingDock ? 0 : 255, duration);
    lgEase(state.indicator, axis, showingDock ? centre : rest, duration);
}

function showPanel(panel) {
    if (isInEditMode) return;
    if (!panel || !panel.actor) return;

    let state = panelStates[panel.panelId];
    if (!state || !state.isEnabled) return;

    if (state.hideDelayTimeout) {
        Mainloop.source_remove(state.hideDelayTimeout);
        state.hideDelayTimeout = null;
    }

    let below = state.isHidden;   // liquid-glass: false when it is called back half way down
    state.isHidden = false;
    state.isHiding = false;
    state.isShowing = true;
    state.lastCheckState = true;
    lgSyncStrip(panel, state);

    let fromY = panel.actor.y;
    panel.actor.set_scale(1.0, 1.0);
    panel.actor.show();
    panel.actor.raise_top();

    resetAllAppletZoom(panel);
    checkAndApplyStyle(panel, false, !below);   // from half way: do not make the window list rebuild icons in view
    // raise_top() makes Cinnamon place the panel anew, at its edge: turn round from where it was seen
    if (!below) panel.actor.y = fromY;
    liquidGlassPop(panel, true, below);
    lgIndicator(panel, state, true);
    lgEase(panel.actor, 'opacity', 255, getPanelSetting(panel, "animationTime"),
           finished => { if (finished) state.isShowing = false; });
}

function hidePanel(panel) {
    if (isInEditMode) return;
    if (!panel || !panel.actor) return;

    let state = panelStates[panel.panelId];
    if (!state || !state.isEnabled) return;
    if (state.isHidden || state.isHiding) return;
    if (hasActiveMenus(panel)) return;

    // liquid-glass: tooltips are children of uiGroup. Walking every actor of the stage for them, with a
    // toString() on each, cost a frame right when the dock starts to sink.
    Main.uiGroup.get_children().forEach(actor => {
        try {
            if (actor.name === 'Tooltip' && actor.visible) actor.hide();
        } catch(e) {}
    });
    resetAllAppletZoom(panel);

    state.isHiding = true;
    state.isShowing = false;
    state.lastCheckState = false;
    liquidGlassPop(panel, false);

    if (getPanelSetting(panel, "showIndicator")) {
        if (state.indicator) updateIndicator(panel);
        else createIndicator(panel);
        lgIndicator(panel, state, false);
    }

    lgEase(panel.actor, 'opacity', 0, getPanelSetting(panel, "animationTime"), finished => {
        if (!finished) return;
        state.isHiding = false;
        if (hasActiveMenus(panel)) {
            showPanel(panel);
            return;
        }
        state.isHidden = true;
        panel.actor.set_scale(0.0, 0.0);
        lgSyncStrip(panel, state);
    }, lgInCubic);   // the glass stays visible while it sinks
}

// ---- liquid-glass patch: watching the pointer only when something depends on it ----
// The hidden dock is woken by a thin strip at its screen edge (an enter event, no polling). The
// 100 ms watcher only runs while a shown dock may have to hide again, or a hide/show is pending.
let lgWakeIds = [];

function lgSyncStrip(panel, state) {
    let wanted = state.isHidden && (state.location === "bottom" || state.location === "top");
    if (!wanted) {
        if (state.lgStrip) state.lgStrip.hide();
        return;
    }
    if (!state.lgStrip) {
        state.lgStrip = new St.Widget({reactive: true, track_hover: true});
        state.lgStrip.connect('enter-event', () => { lgWake(); return Clutter.EVENT_PROPAGATE; });
        Main.layoutManager.addChrome(state.lgStrip,
            {affectsStruts: false, affectsInputRegion: true, visibleInFullscreen: false});
    }
    let monitor = getMonitorGeometry(panel);
    let pixels = Math.max(2, getPanelSetting(panel, "hoverPixels"));
    let width = Math.min(Math.max(state.lastWidth || 200, getPanelSetting(panel, "minWidth") || 0), monitor.width - 40);
    state.lgStrip.set_size(width, pixels);
    state.lgStrip.set_position(Math.round(monitor.x + (monitor.width - width) / 2),
        state.location === "top" ? monitor.y : monitor.y + monitor.height - pixels);
    state.lgStrip.show();
}

function lgDestroyStrips() {
    for (let id in panelStates) {
        let state = panelStates[id];
        if (!state.lgStrip) continue;
        Main.layoutManager.removeChrome(state.lgStrip);
        state.lgStrip.destroy();
        state.lgStrip = null;
    }
}

// Another workspace: the dock goes or comes back by what is there now. It used to be made transparent at
// every switch, and stayed invisible unless a maximised window hid and revealed it again.
function lgWorkspaceSwitched() {
    if (isInEditMode) return;
    let eachDock = todo => Main.panelManager.panels.forEach(panel => {
        if (!panel || !panel.actor || !shouldApplyToPanel(panel)) return;
        let state = panelStates[panel.panelId];
        if (!state || !state.isEnabled) return;
        try { todo(panel, state); } catch (e) { global.logError('liquid-glass dock, workspace: ' + e); }
    });
    eachDock((panel, state) => {
        if (state.hideDelayTimeout) {
            Mainloop.source_remove(state.hideDelayTimeout);
            state.hideDelayTimeout = null;
        }
        checkAndApplyStyle(panel, true);
    });
    // the focus moves to the new workspace a moment later
    Mainloop.timeout_add(100, function() {
        eachDock((panel, state) => {
            let cover = getPanelSetting(panel, "hideOnFullscreen");
            if (cover ? hasMaximizedOrFullscreenWindow(panel) : getPanelSetting(panel, "autoHide")) hidePanel(panel);
            else if (state.isHidden || state.isHiding) showPanel(panel);
        });
        return false;
    });
}

function lgWake() {
    if (!pointerWatcher && lgWakeIds.length)
        pointerWatcher = Mainloop.timeout_add(100, lgWatchTick);
}

function lgStillWatching() {
    return Main.panelManager.panels.some(panel => {
        if (!panel || !panel.actor || !shouldApplyToPanel(panel)) return false;
        let state = panelStates[panel.panelId];
        if (!state || !state.isEnabled) return false;
        if (state.isShowing || state.isHiding || state.hideDelayTimeout) return true;
        if (state.isHidden) return false;
        return getPanelSetting(panel, "autoHide") ||
            (getPanelSetting(panel, "hideOnFullscreen") && hasMaximizedOrFullscreenWindow(panel));
    });
}

function lgConnectWake() {
    if (lgWakeIds.length) return;
    let on = (object, signal) => lgWakeIds.push([object, object.connect(signal, () => lgWake())]);
    on(global.display, 'notify::focus-window');
    on(global.display, 'in-fullscreen-changed');
    for (let signal of ['size-change', 'map', 'destroy', 'minimize', 'unminimize', 'switch-workspace'])
        on(global.window_manager, signal);
}

function lgDisconnectWake() {
    for (let [object, id] of lgWakeIds) object.disconnect(id);
    lgWakeIds = [];
}

function disableAutoHide(indicatorStatus) {
    lgStopMotion();
    lgDisconnectWake();
    lgDestroyStrips();
    if (pointerWatcher) {
        Mainloop.source_remove(pointerWatcher);
        pointerWatcher = null;
    }
    
    Main.panelManager.panels.forEach(panel => {
        let state = panelStates[panel.panelId];
        if (state) {
            state.isEnabled = false;
            
            if (state.hideDelayTimeout) {
                Mainloop.source_remove(state.hideDelayTimeout);
                state.hideDelayTimeout = null;
            }
            
            if (state.animationTimer) {
                Mainloop.source_remove(state.animationTimer);
                state.animationTimer = null;
            }
            
            if (state.marginAnimationTimer) {
                Mainloop.source_remove(state.marginAnimationTimer);
                state.marginAnimationTimer = null;
            }
            
            Tweener.removeTweens(panel.actor);
            
            if (indicatorStatus !== "keepIndicators") {
                destroyIndicator(panel);
                panel.actor.opacity = 255;
                panel.actor.show();
                state.isHidden = false;
            }
        }
    });
}

function updateMenuPositions() {
    if (isInEditMode) return;
    
    Main.panelManager.panels.forEach(panel => {
        if (!shouldApplyToPanel(panel)) return;
        if (!panel || !panel.actor) return;
        
        let state = panelStates[panel.panelId];
        if (!state) return;
        
        cleanupTrackedMenus(panel);
        
        try {
            state.trackedMenus.forEach(menu => {
                updateMenuPosition(panel, menu);
            });
        } catch(e) {}
    });
}

function updateMenuPosition(panel, menu) {
    // liquid-glass patch: menu anchoring moved to Mac Dock FX
}

// liquid-glass patch: applets coming, going or changing width relayout the panel's three boxes,
// so listen to that instead of asking twice a second. Checked once per burst, before the redraw.
let lgSizeIds = [];
let lgSizeLaterId = 0;

function lgQueueSizeCheck() {
    if (lgSizeLaterId) return;
    lgSizeLaterId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
        lgSizeLaterId = 0;
        if (isInEditMode || isTransitioningWorkspace) return false;
        Main.panelManager.panels.forEach(panel => {
            if (!panel || !panel.actor || !shouldApplyToPanel(panel)) return;
            let state = panelStates[panel.panelId];
            if (!state || !state.isEnabled || state.isHidden) return;
            try {
                checkAndApplyStyle(panel, false, true);
            } catch (e) { global.logError('centered dock: size check: ' + e); }
        });
        return false;
    });
}

function startSizeMonitoring() {
    lgStopSizeMonitoring();
    Main.panelManager.panels.forEach(panel => {
        if (!panel || !panel.actor || !shouldApplyToPanel(panel)) return;
        for (let box of [panel._leftBox, panel._centerBox, panel._rightBox]) {
            if (box) lgSizeIds.push([box, box.connect('queue-relayout', lgQueueSizeCheck)]);
        }
    });
    lgQueueSizeCheck();
}

function lgStopSizeMonitoring() {
    for (let [box, id] of lgSizeIds) { try { box.disconnect(id); } catch (e) {} }
    lgSizeIds = [];
    if (lgSizeLaterId) { Meta.later_remove(lgSizeLaterId); lgSizeLaterId = 0; }
}

// The dock's width follows a damped spring. Only Clutter margins and width change per frame: a
// set_style per frame would restyle the panel and every applet each time.
function lgStopWidth(state) {
    if (state && state.widthAnim) state.widthAnim.finish();
}

function lgSpringWidth(panel, state, from, to, monitorWidth) {
    let actor = panel.actor;
    let place = margin => {
        let m = Math.max(0, Math.round(margin));
        actor.margin_left = m;
        actor.margin_right = m;
        actor.width = monitorWidth - 2 * m;
    };
    if (state.widthAnim) {                  // already moving: new target, same velocity
        state.widthAnim.target = to;
        place(state.widthAnim.x);
        return;
    }
    let timeline = new Clutter.Timeline({duration: 1000, repeat_count: -1});
    let anim = {x: from, v: 0, target: to, last: 0};
    anim.finish = () => {
        timeline.stop();
        place(anim.target);
        state.widthAnim = null;
        state.isAnimating = false;
    };
    timeline.connect('new-frame', () => {
        let now = GLib.get_monotonic_time();
        let dt = anim.last ? Math.min((now - anim.last) / 1e6, 1 / 30) : 1 / 60;
        anim.last = now;
        for (let h = dt / 4, i = 0; i < 4; i++) {
            anim.v += (-240 * (anim.x - anim.target) - 31 * anim.v) * h;
            anim.x += anim.v * h;
        }
        if (Math.abs(anim.x - anim.target) < 0.3 && Math.abs(anim.v) < 6) anim.finish();
        else place(anim.x);
    });
    state.widthAnim = anim;
    state.isAnimating = true;
    place(from);
    timeline.start();
}

// Set the inline style only when it differs (Blur Cinnamon appends its own rules after ours)
function lgSetStyle(panel, style) {
    if (!(panel.actor.get_style() || '').startsWith(style)) panel.actor.set_style(style);
}

function checkAndApplyStyle(panel, forceApply, fromMonitor) {
    if (isInEditMode && !forceApply) return;
    if (!panel || !panel.actor) return;
    
    let state = panelStates[panel.panelId];
    if (!state || !state.isEnabled) return;
    
    if (!forceApply && (panel._editMode || (panel.peekDesktop && panel.peekDesktop._editMode))) {
        return;
    }
    
    if (!panel._leftBox || !panel._centerBox || !panel._rightBox) return;
    
    // liquid-glass patch: the 500 ms size monitor used to tell every applet "panel height changed"
    // each time, which made the window list rebuild all its icons twice a second (icons pulsed and
    // wasted CPU). From the monitor, only do that when the height really changed.
    let lgHeight = panel.actor.height;
    let lgSkip = fromMonitor && state.lgAppletHeight === lgHeight;
    state.lgAppletHeight = lgHeight;
    if (!lgSkip) [panel._leftBox, panel._centerBox, panel._rightBox].forEach(box => {
        box.get_children().forEach(child => {
            if (child._applet && child._applet._updateApplet) {
                child._applet._updateApplet();
            }
            if (child._applet && child._applet.on_panel_height_changed) {
                child._applet.on_panel_height_changed();
            }
            if (child.actor) {
                child.actor.queue_relayout();
            }
        });
    });
    
    let panelPadding = 20;
    let newWidth, newHeight;
    
    try {
        if (state.location === "bottom" || state.location === "top") {
            let [minWidth, leftWidth] = panel._leftBox.get_preferred_width(-1);
            let [minWidth2, centerWidth] = panel._centerBox.get_preferred_width(-1);
            let [minWidth3, rightWidth] = panel._rightBox.get_preferred_width(-1);
            
            let contentWidth = leftWidth + centerWidth + rightWidth;
            let minPanelWidth = getPanelSetting(panel, "minWidth") || 0;
            newWidth = Math.max(contentWidth + (panelPadding * 2), minPanelWidth, 50);
            newHeight = state.lastHeight;
        } else if (state.location === "left" || state.location === "right") {
            let [minHeight, leftHeight] = panel._leftBox.get_preferred_height(-1);
            let [minHeight2, centerHeight] = panel._centerBox.get_preferred_height(-1);
            let [minHeight3, rightHeight] = panel._rightBox.get_preferred_height(-1);
            
            let contentHeight = leftHeight + centerHeight + rightHeight;
            
            let [minWidth, leftWidth] = panel._leftBox.get_preferred_width(-1);
            let [minWidth2, centerWidth] = panel._centerBox.get_preferred_width(-1);
            let [minWidth3, rightWidth] = panel._rightBox.get_preferred_width(-1);
            
            let contentWidth = Math.max(leftWidth, centerWidth, rightWidth);
            
            newHeight = Math.max(contentHeight + (panelPadding * 2), 40);
            newWidth = Math.max(contentWidth + (panelPadding * 2), 40);
        }
    } catch(e) {
        return;
    }

    if (newWidth !== state.lastWidth || newHeight !== state.lastHeight || (forceApply && !state.isAnimating)) {
        state.lastWidth = newWidth;
        state.lastHeight = newHeight;
        applyStyle(panel, forceApply);
        
        if (state.indicator && getPanelSetting(panel, "showIndicator")) {
            updateIndicator(panel);
        }
    }
}

function applyStyle(panel, forceApply) {
    if (isInEditMode && !forceApply) return;
    if (!panel || !panel.actor) return;
    
    let state = panelStates[panel.panelId];
    if (!state || !state.isEnabled) return;
    
    let transparency = getPanelSetting(panel, "transparency") / 100.0;
    let heightOffset = getPanelSetting(panel, "heightOffset");
    let monitor = getMonitorGeometry(panel);
    
    let savedOpacity = state.isHidden ? 0 : panel.actor.opacity;
    
    let panelPadding = 20;
    
    try {
        if (state.location === "bottom" || state.location === "top") {
            if (!panel._leftBox || !panel._centerBox || !panel._rightBox) return;
            
            let adjustedOffset = state.location === "top" ? -heightOffset : heightOffset;
            
            let [minWidth, leftWidth] = panel._leftBox.get_preferred_width(-1);
            let [minWidth2, centerWidth] = panel._centerBox.get_preferred_width(-1);
            let [minWidth3, rightWidth] = panel._rightBox.get_preferred_width(-1);
            let contentWidth = leftWidth + centerWidth + rightWidth;
            
            let minPanelWidth = getPanelSetting(panel, "minWidth") || 0;
            let actualContentWidth = contentWidth + (panelPadding * 2);
            
            let maxAllowedWidth = monitor.width - 40;
            let desiredWidth = Math.max(actualContentWidth, minPanelWidth);
            desiredWidth = Math.min(desiredWidth, maxAllowedWidth);
            
            let extraPadding = 0;
            if (minPanelWidth > actualContentWidth && minPanelWidth <= maxAllowedWidth) {
                extraPadding = Math.floor((minPanelWidth - actualContentWidth) / 2);
            }
            
            let totalPadding = panelPadding + extraPadding;
            let desiredMargin = (monitor.width - desiredWidth) / 2;
            
            let sizeDiff = Math.abs(state.previousWidth - desiredWidth);
            let paddingDiff = Math.abs((state.previousPadding || panelPadding) - totalPadding);
            
            let style = 'border-radius: ' + (state.location === "top" ? 17 : 18) + 'px;' /* liquid-glass patch */ +
                'padding: 0px ' + totalPadding + 'px;' +
                'margin-left: ' + desiredMargin + 'px;' +
                'margin-right: ' + desiredMargin + 'px;' +
                'border: 1px solid transparent; box-shadow: none;' + /* liquid-glass patch: the glass is the edge */
                'opacity: ' + transparency + ';';
            let animate = (state.widthAnim || sizeDiff > 5) && !state.isHiding && !state.isShowing && state.previousWidth > 0;
            let fromMargin = state.widthAnim ? state.widthAnim.x : (monitor.width - state.previousWidth) / 2;
            lgSetStyle(panel, style);
            // liquid-glass patch: a restyle during the fade must leave the opacity to the fade
            if (!lgMoving(panel.actor, 'opacity')) panel.actor.opacity = savedOpacity;
            if (animate) lgSpringWidth(panel, state, fromMargin, desiredMargin, monitor.width);
            state.previousWidth = desiredWidth;
            state.previousPadding = totalPadding;
            
            let targetY = state.originalY + adjustedOffset;
            if (panel.actor.y !== targetY && !state.lgRising) { /* liquid-glass: not while the dock slides */
                panel.actor.y = targetY;
            }
            if (panel.actor.x !== state.originalX) {
                panel.actor.x = state.originalX;
            }
            panel.actor.fixed_position_set = true;
        } else if (state.location === "left" || state.location === "right") {
            let adjustedOffset = state.location === "left" ? -heightOffset : heightOffset;
            
            let { usableHeight, usableTopOffset } = getUsableHeight(panel);
            
            let minPanelHeight = getPanelSetting(panel, "minWidth") || 0;
            let actualHeight = state.lastHeight || 200;
            let desiredHeight = Math.max(actualHeight, minPanelHeight);
            
            let maxAllowedHeight = usableHeight - 40;
            desiredHeight = Math.min(desiredHeight, maxAllowedHeight);
            desiredHeight = Math.max(desiredHeight, 50);
            
            let desiredMargin = (usableHeight - desiredHeight) / 2;
            
            let sizeDiff = Math.abs(state.previousHeight - desiredHeight);
            
            lgSetStyle(panel,
                'border-radius: 18px;' + /* liquid-glass patch */
                'padding: ' + panelPadding + 'px 0px;' +
                'margin-top: ' + desiredMargin + 'px;' +
                'margin-bottom: ' + desiredMargin + 'px;' +
                'border: 1px solid transparent; box-shadow: none;' +
                'opacity: ' + transparency + ';');
            if (!lgMoving(panel.actor, 'opacity')) panel.actor.opacity = savedOpacity;
            state.previousHeight = desiredHeight;
            
            let targetX = state.originalX + adjustedOffset;
            if (panel.actor.x !== targetX) {
                panel.actor.x = targetX;
            }
            if (panel.actor.y !== state.originalY) {
                panel.actor.y = state.originalY;
            }
            panel.actor.fixed_position_set = true;
        }
    } catch(e) {}
}

function applyStyleToAll() {
    if (isInEditMode) return;
    
    Main.panelManager.panels.forEach(panel => {
        if (!shouldApplyToPanel(panel)) return;
        if (!panel || !panel.actor) return;
        
        try {
            applyStyle(panel);
        } catch(e) {}
    });
}

function disable() {
    // liquid-glass patch: put the panel boxes back if the dock was hidden when disabled
    lgStopMotion();
    try {
        Main.panelManager.panels.forEach(panel => {
            if (!panel) return;
            [panel._leftBox, panel._centerBox, panel._rightBox].forEach(box => {
                if (box) { box.remove_all_transitions(); box.translation_y = 0; box.set_scale(1.0, 1.0); }
            });
        });
    } catch (e) {}
    lgStopSizeMonitoring();
    for (let id in panelStates) lgStopWidth(panelStates[id]);
    cleanupAllPanels();
    if (globalSettings) {
        globalSettings.finalize();
        globalSettings = null;
    }
}

// ---- liquid-glass patch (2026-11-26) ----
// Gaming guard: true when the focused window is truly fullscreen, or the glass-profile gaming profile is on.
function liquidGlassGameGuard() {
    try {
        let w = global.display.focus_window;
        if (w && w.is_fullscreen()) return true;
        let state = GLib.get_user_state_dir() + '/glass-profile/saved';
        return GLib.file_test(state, GLib.FileTest.EXISTS);
    } catch (e) {
        return false;
    }
}

// Pop-up: the icons rise from below with a small overshoot while the dock fades in, and sink when it hides.
function liquidGlassPop(panel, showing, below) {
    // liquid-glass patch: the whole dock (glass pill + icons) rises from below the screen edge with a soft
    // spring when it appears and sinks when it hides. The real y is animated (not a transform) so Blur
    // Cinnamon's backdrop, which follows the panel's allocation, moves with it. The three places that
    // normally snap y back to its target wait while state.lgRising is set.
    try {
        let state = panelStates[panel.panelId];
        if (!state || panel.panelPosition !== imports.ui.panel.PanelLoc.bottom) return;
        let animTime = getPanelSetting(panel, "animationTime") || 250;
        let heightOffset = getPanelSetting(panel, "heightOffset") || 0;
        let targetY = lgRestY(panel) + heightOffset;
        let rise = Math.round(panel.actor.height * 0.9) + 12;
        let actor = panel.actor;
        lgStopEase(actor, 'y', true);   // first: the move it ends clears lgRising
        if (showing) {
            if (below) actor.y = targetY + rise;      // else carry on from where it is
            state.lgRising = true;
            lgEase(actor, 'y', targetY, animTime + 170, finished => {
                state.lgRising = false;
                if (finished && !state.isHidden && actor.y !== targetY) actor.y = targetY;
            }, lgOutBack);
        } else {
            state.lgRising = true;
            lgEase(actor, 'y', targetY + rise, animTime, () => { state.lgRising = false; }, lgInQuad);
        }
        [panel._leftBox, panel._centerBox, panel._rightBox].forEach(box => {
            if (!box) return;
            box.remove_all_transitions();
            box.translation_y = 0;
            box.set_pivot_point(0.5, 1.0);
            if (showing) {
                if (below) box.set_scale(0.85, 0.85);
                lgEase(box, 'scale', 1.0, animTime + 170, null, lgOutBack);
            } else {
                lgEase(box, 'scale', 0.9, animTime, null, lgInQuad);
            }
        });
    } catch (e) { global.logError('liquid-glass dock rise: ' + e); }
}
