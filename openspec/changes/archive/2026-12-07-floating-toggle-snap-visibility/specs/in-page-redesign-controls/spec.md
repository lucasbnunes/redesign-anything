# Spec Delta

## ADDED Requirements

### Requirement: Dragging previews the snap destination
The floating control SHALL show, while a pointer drag is active, a non-interactive placeholder at the viewport corner where the control will land when released. The placeholder SHALL match the control's current footprint, SHALL appear only after the drag passes the movement activation threshold, SHALL move to the pointer's target corner when the drag crosses a viewport midline, and SHALL be removed when the drag ends.

#### Scenario: Active drag shows the landing corner
- **WHEN** a pointer drag passes the movement activation threshold
- **THEN** a placeholder the size of the control appears at the corner that will receive the control on release, and the placeholder does not intercept pointer input

#### Scenario: Drag crosses a viewport midline
- **WHEN** an active drag moves the control's center into a different viewport quadrant
- **THEN** the placeholder moves to the corner of that quadrant

#### Scenario: Drag ends
- **WHEN** the user releases or cancels an active drag
- **THEN** the placeholder is removed and the control settles at the corner the placeholder marked

#### Scenario: Press without movement shows no placeholder
- **WHEN** a press is released before the drag passes the movement activation threshold
- **THEN** no placeholder appears and the activation behaves as an ordinary click

### Requirement: The control settles visibly at its snap target
The floating control SHALL move visibly from its release position to the snap corner when a drag is released, instead of appearing at the corner instantly. While the pointer still holds the control, the control SHALL track the pointer without settle-animation delay.

#### Scenario: Release away from the marked corner
- **WHEN** the user releases the control at a position other than the marked corner
- **THEN** the control moves continuously from the release position to the marked corner

#### Scenario: The pointer still holds the control
- **WHEN** an active drag moves the pointer
- **THEN** the control stays under the pointer without settle-animation delay

### Requirement: The control states its snap rule before dragging
The floating control SHALL expose a text hint on its draggable surface that states that dragging moves the control to the nearest viewport corner.

#### Scenario: Surface is inspected before the first drag
- **WHEN** the user hovers the control surface
- **THEN** a text hint states that dragging snaps the control to the nearest viewport corner
