import { deriveAddonSelections, deriveCustomAddonText } from "./Products";

jest.mock("../components/Layout", () => ({ Layout: ({ children }) => children }));
jest.mock("react-router-dom", () => ({ Link: () => null, useLocation: () => ({}), useNavigate: () => () => {}, useParams: () => ({}) }), { virtual: true });

// Regression: saving a dish unchanged used to drop its add-ons, because the add-on row id was read as a product id.
const products = [{ id: "prod-fries", name: "French Fries" }, { id: "prod-burger", name: "Burger" }];

test("typed add-ons keep their name and price when the form loads", () => {
  const product = { addon_options: [{ id: "addon-row-1", linked_product_id: null, name: "Extra Shot Coffee", price: 25 }] };
  expect(deriveAddonSelections(product, products)).toEqual([]);
  expect(deriveCustomAddonText(product, products)).toContain("Extra Shot Coffee");
});

test("linked add-ons load as product links, also for older data that stored the product id", () => {
  const product = { addon_options: [
    { id: "addon-row-2", linked_product_id: "prod-fries", name: "French Fries", price: 60 },
    { id: "prod-burger", name: "Burger", price: 90 },
  ] };
  expect(deriveAddonSelections(product, products)).toEqual(["prod-fries", "prod-burger"]);
  expect(deriveCustomAddonText(product, products)).toBe("");
});
