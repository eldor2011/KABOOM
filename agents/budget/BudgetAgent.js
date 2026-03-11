class BudgetAgent {
  async handleTask(task, context) {
    const project = normalizeProject(task.payload);
    const quantities = calculateQuantities(project);
    const lineItems = buildBudgetLineItems(project, quantities);
    const totals = calculateTotals(lineItems, project);

    return {
      agentId: context.agent.id,
      taskId: task.id,
      taskType: task.type,
      budget: {
        project: {
          name: project.projectName,
          currency: project.currency,
          areaSqm: round(project.areaSqm),
          rooms: project.rooms.length
        },
        quantities,
        lineItems,
        totals
      }
    };
  }
}

function normalizeProject(payload = {}) {
  const rooms = Array.isArray(payload.rooms) ? payload.rooms.map(normalizeRoom) : [];
  const areaSqm =
    Number.isFinite(Number(payload.areaSqm)) && Number(payload.areaSqm) > 0
      ? Number(payload.areaSqm)
      : rooms.reduce((sum, room) => sum + room.floorAreaSqm, 0);

  return {
    projectName: payload.projectName || "Renovation Budget",
    currency: payload.currency || "EUR",
    wasteFactor: clampPercent(payload.wasteFactor, 0.1),
    laborRatePerHour: positiveNumber(payload.laborRatePerHour, 22),
    contingencyPercent: clampPercent(payload.contingencyPercent, 0.08),
    marginPercent: clampPercent(payload.marginPercent, 0.12),
    areaSqm,
    rooms,
    customLineItems: Array.isArray(payload.lineItems)
      ? payload.lineItems.map(normalizeLineItem)
      : []
  };
}

function normalizeRoom(room = {}) {
  const widthM = positiveNumber(room.widthM, 0);
  const lengthM = positiveNumber(room.lengthM, 0);
  const heightM = positiveNumber(room.heightM, 2.7);
  const openings = Array.isArray(room.openings) ? room.openings.map(normalizeOpening) : [];
  const floorAreaSqm = positiveNumber(room.floorAreaSqm, widthM * lengthM);
  const wallAreaSqm = positiveNumber(
    room.wallAreaSqm,
    Math.max(0, 2 * (widthM + lengthM) * heightM - openings.reduce((sum, opening) => sum + opening.areaSqm, 0))
  );

  return {
    name: room.name || "Room",
    widthM,
    lengthM,
    heightM,
    floorAreaSqm,
    wallAreaSqm,
    ceilingAreaSqm: positiveNumber(room.ceilingAreaSqm, floorAreaSqm),
    openings
  };
}

function normalizeOpening(opening = {}) {
  const widthM = positiveNumber(opening.widthM, 0);
  const heightM = positiveNumber(opening.heightM, 0);
  const quantity = positiveNumber(opening.quantity, 1);

  return {
    widthM,
    heightM,
    quantity,
    areaSqm: round(widthM * heightM * quantity)
  };
}

function normalizeLineItem(item = {}) {
  const quantity = positiveNumber(item.quantity, 0);
  const unitCost = positiveNumber(item.unitCost, 0);

  return {
    category: item.category || "custom",
    name: item.name || "Custom Item",
    unit: item.unit || "unit",
    quantity: round(quantity),
    unitCost: round(unitCost),
    laborHours: round(positiveNumber(item.laborHours, 0)),
    subtotal: round(quantity * unitCost)
  };
}

function calculateQuantities(project) {
  const floorAreaSqm = project.rooms.reduce((sum, room) => sum + room.floorAreaSqm, 0) || project.areaSqm;
  const wallAreaSqm = project.rooms.reduce((sum, room) => sum + room.wallAreaSqm, 0);
  const ceilingAreaSqm = project.rooms.reduce((sum, room) => sum + room.ceilingAreaSqm, 0);
  const paintCoverageSqm = 10;
  const tileCoverageSqm = 1;

  return {
    floorAreaSqm: round(floorAreaSqm),
    wallAreaSqm: round(wallAreaSqm),
    ceilingAreaSqm: round(ceilingAreaSqm),
    paintLiters: round(((wallAreaSqm + ceilingAreaSqm) * (1 + project.wasteFactor)) / paintCoverageSqm),
    flooringSqm: round(floorAreaSqm * (1 + project.wasteFactor)),
    tilesSqm: round(floorAreaSqm * (1 + project.wasteFactor) / tileCoverageSqm)
  };
}

function buildBudgetLineItems(project, quantities) {
  const generatedItems = [
    createLineItem({
      category: "materials",
      name: "Wall and ceiling paint",
      unit: "liter",
      quantity: quantities.paintLiters,
      unitCost: 8,
      laborHours: quantities.paintLiters * 0.35
    }),
    createLineItem({
      category: "materials",
      name: "Flooring",
      unit: "sqm",
      quantity: quantities.flooringSqm,
      unitCost: 24,
      laborHours: quantities.flooringSqm * 0.45
    }),
    createLineItem({
      category: "materials",
      name: "Tiles",
      unit: "sqm",
      quantity: quantities.tilesSqm,
      unitCost: 18,
      laborHours: quantities.tilesSqm * 0.4
    })
  ];

  const customItems = project.customLineItems.map((item) => ({
    ...item,
    subtotal: round(item.quantity * item.unitCost)
  }));

  return [...generatedItems, ...customItems];
}

function createLineItem({ category, name, unit, quantity, unitCost, laborHours }) {
  return {
    category,
    name,
    unit,
    quantity: round(quantity),
    unitCost: round(unitCost),
    laborHours: round(laborHours),
    subtotal: round(quantity * unitCost)
  };
}

function calculateTotals(lineItems, project) {
  const materialsTotal = round(lineItems.reduce((sum, item) => sum + item.subtotal, 0));
  const laborHours = round(lineItems.reduce((sum, item) => sum + item.laborHours, 0));
  const laborTotal = round(laborHours * project.laborRatePerHour);
  const baseTotal = round(materialsTotal + laborTotal);
  const contingencyTotal = round(baseTotal * project.contingencyPercent);
  const marginTotal = round(baseTotal * project.marginPercent);
  const grandTotal = round(baseTotal + contingencyTotal + marginTotal);

  return {
    materialsTotal,
    laborHours,
    laborRatePerHour: round(project.laborRatePerHour),
    laborTotal,
    baseTotal,
    contingencyPercent: round(project.contingencyPercent * 100),
    contingencyTotal,
    marginPercent: round(project.marginPercent * 100),
    marginTotal,
    grandTotal
  };
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function clampPercent(value, fallback) {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }

  return parsed > 1 ? parsed / 100 : parsed;
}

function round(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

module.exports = { BudgetAgent };
